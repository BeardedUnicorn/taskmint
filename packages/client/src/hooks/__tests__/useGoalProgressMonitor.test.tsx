import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ReactNode } from 'react';
import { useGoalProgressMonitor, nextGoalMilestone, EXCEEDED_TIER } from '../useGoalProgressMonitor';
import { useDailyGoals, useWeeklyGoals } from '../useGoals';
import { GoalProvider } from '../../contexts/GoalContext';
import { STORAGE_KEYS } from '../../constants';
import { Task } from '../../types/task';
import { TaskSession, TimerState } from '../../types/timer';
import { formatDateString } from '../../utils/dateHelpers';
import { announceAppRecordsChange, fakeBackend, seedAppRecords } from '../../testing';
import { readAppRecord } from '../../services/appRecords';
import { noteGoalAlarm } from '../../utils/goalAlarms';

const mockNotify = vi.hoisted(() => vi.fn(() => 'toast-1'));
vi.mock('../../contexts/NotificationContext', () => ({
  useNotification: () => ({ notify: mockNotify }),
}));

const HOUR = 3_600_000;
const tasks: Task[] = [
  {
    id: 'task-1',
    name: 'Annotation',
    hourlyRate: 60,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
];

/** A session whose timer has been running for `hours` at $60/hr. */
function runningFor(hours: number): TaskSession[] {
  const start = new Date(Date.now() - hours * HOUR);
  return [
    {
      id: 's-1',
      taskId: 'task-1',
      taskName: 'Annotation',
      hourlyRate: 60,
      timerInstances: [
        {
          id: 'i-1',
          sessionId: 's-1',
          startTime: start.toISOString(),
          pausedDuration: 0,
          state: TimerState.running,
          createdAt: start.toISOString(),
          updatedAt: start.toISOString(),
        },
      ],
      totalDuration: 0,
      isActive: true,
      date: formatDateString(start),
      createdAt: start.toISOString(),
      updatedAt: start.toISOString(),
    },
  ];
}

function storeGoal(targetAmount: number, lastNotificationDate = formatDateString(new Date())) {
  const now = new Date().toISOString();
  seedAppRecords({
    [STORAGE_KEYS.DAILY_GOAL]: {
      targetAmount,
      currency: 'USD',
      isEnabled: true,
      lastNotifiedPercent: 0,
      lastNotificationDate,
      createdAt: now,
      updatedAt: now,
    },
  });
}

const wrapper = ({ children }: { children: ReactNode }) => <GoalProvider>{children}</GoalProvider>;

describe('useGoalProgressMonitor', () => {
  beforeEach(() => {
    window.localStorage.clear();
    // Local noon: a timer started an hour or two "ago" is still today's,
    // whatever time the suite runs (it failed just after midnight). Only Date
    // is faked, so the hook's interval and waitFor keep real timers.
    vi.useFakeTimers({ toFake: ['Date'] });
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    vi.setSystemTime(noon);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts the running timer in today's earnings", () => {
    storeGoal(100);
    const { result } = renderHook(() => useGoalProgressMonitor('day', { sessions: runningFor(0.5), tasks }), {
      wrapper,
    });

    expect(result.current.enabled).toBe(true);
    expect(result.current.target).toBe(100);
    expect(result.current.earned).toBeCloseTo(30, 1);
    expect(result.current.percent).toBeCloseTo(30, 0);
  });

  it('records a milestone while the timer is still running', async () => {
    storeGoal(100);
    const { result } = renderHook(
      () => ({
        progress: useGoalProgressMonitor('day', { sessions: runningFor(1), tasks }),
        goals: useDailyGoals(),
      }),
      { wrapper }
    );

    await waitFor(() => expect(result.current.goals.currentGoal?.lastNotifiedPercent).toBe(50));
  });

  it("records a milestone a phone's alarm announced without announcing it again", async () => {
    storeGoal(100);
    noteGoalAlarm('day', 50, Date.now() - HOUR / 6, Date.now() - HOUR);
    const { result } = renderHook(
      () => ({
        progress: useGoalProgressMonitor('day', { sessions: runningFor(1), tasks }),
        goals: useDailyGoals(),
      }),
      { wrapper }
    );

    await waitFor(() => expect(result.current.goals.currentGoal?.lastNotifiedPercent).toBe(50));
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("saves today's target, and saves it again if it changes today", async () => {
    storeGoal(100);
    const today = formatDateString(new Date());
    const { result } = renderHook(
      () => ({
        progress: useGoalProgressMonitor('day', { sessions: runningFor(0.25), tasks }),
        goals: useDailyGoals(),
      }),
      { wrapper }
    );

    await waitFor(() => expect(result.current.goals.achievements.find(r => r.date === today)?.goalAmount).toBe(100));
    await act(async () => {
      await result.current.goals.updateGoal({ targetAmount: 120 });
    });
    await waitFor(() => expect(result.current.goals.achievements.find(r => r.date === today)?.goalAmount).toBe(120));
    expect(result.current.goals.achievements.filter(r => r.date === today)).toHaveLength(1);
  });

  it('keeps a target saved in Settings when the monitor then records a milestone', async () => {
    // 1.5h at $60 = $90: 45% of $200, no milestone yet
    storeGoal(200);
    const { result } = renderHook(
      () => ({
        progress: useGoalProgressMonitor('day', { sessions: runningFor(1.5), tasks }),
        settings: useDailyGoals(),
      }),
      { wrapper }
    );
    await waitFor(() => expect(result.current.progress.percent).toBeCloseTo(45, 0));
    expect(result.current.settings.currentGoal?.lastNotifiedPercent).toBe(0);

    // Settings lowers the target to $100: now 90%, so the monitor writes the
    // 75% milestone. With separate copies it wrote back its own goal and
    // reverted the target to $200.
    await act(async () => {
      await result.current.settings.updateGoal({ targetAmount: 100 });
    });

    await waitFor(() => expect(result.current.settings.currentGoal?.lastNotifiedPercent).toBe(75));
    expect(result.current.settings.currentGoal?.targetAmount).toBe(100);
    expect(readAppRecord(STORAGE_KEYS.DAILY_GOAL)).toMatchObject({ targetAmount: 100, lastNotifiedPercent: 75 });
  });

  it('moves to the new day on its own, with no timer running', async () => {
    // Left open overnight: an hour's work that ended at 23:00
    vi.useFakeTimers();
    const evening = new Date();
    evening.setHours(23, 30, 0, 0);
    vi.setSystemTime(evening);
    const yesterday = formatDateString(evening);
    storeGoal(100, yesterday);
    const start = new Date(evening.getTime() - 1.5 * HOUR);
    const sessions: TaskSession[] = [
      {
        ...runningFor(0)[0],
        timerInstances: [
          {
            id: 'i-1',
            sessionId: 's-1',
            startTime: start.toISOString(),
            endTime: new Date(start.getTime() + HOUR).toISOString(),
            duration: HOUR,
            pausedDuration: 0,
            state: TimerState.stopped,
            createdAt: start.toISOString(),
            updatedAt: start.toISOString(),
          },
        ],
        totalDuration: HOUR,
        isActive: false,
        date: yesterday,
      },
    ];
    const { result } = renderHook(
      () => ({ progress: useGoalProgressMonitor('day', { sessions, tasks }), goals: useDailyGoals() }),
      { wrapper }
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.progress.earned).toBeCloseTo(60, 1);

    // Past midnight, nothing else changing
    await act(() => vi.advanceTimersByTimeAsync(HOUR));

    const today = formatDateString(new Date());
    expect(today).not.toBe(yesterday);
    expect(result.current.progress.earned).toBe(0);
    expect(result.current.progress.percent).toBe(0);
    // (and the day's milestones start over)
    expect(result.current.goals.currentGoal?.lastNotificationDate).toBe(today);
  });

  it('reports nothing when no goal is set', () => {
    const { result } = renderHook(() => useGoalProgressMonitor('day', { sessions: runningFor(1), tasks }), { wrapper });
    expect(result.current.enabled).toBe(false);
    expect(result.current.percent).toBe(0);
  });
});

describe('useDailyGoals', () => {
  it('needs the provider', () => {
    expect(() => renderHook(() => useDailyGoals())).toThrow(/useDailyGoals must be used within a GoalProvider/);
    expect(() => renderHook(() => useWeeklyGoals())).toThrow(/useWeeklyGoals must be used within a GoalProvider/);
  });
});

/** A stopped timer that ran `hours` from `start` at $60/hr. */
function workedAt(start: Date, hours: number, id: string): TaskSession {
  const end = new Date(start.getTime() + hours * HOUR);
  return {
    ...runningFor(0)[0],
    id,
    timerInstances: [
      {
        id: `${id}-i`,
        sessionId: id,
        startTime: start.toISOString(),
        endTime: end.toISOString(),
        duration: hours * HOUR,
        pausedDuration: 0,
        state: TimerState.stopped,
        createdAt: start.toISOString(),
        updatedAt: end.toISOString(),
      },
    ],
    totalDuration: hours * HOUR,
    isActive: false,
    date: formatDateString(start),
  };
}

function storeWeeklyGoal(targetAmount: number, lastNotificationDate: string) {
  const now = new Date().toISOString();
  seedAppRecords({
    [STORAGE_KEYS.WEEKLY_GOAL]: {
      targetAmount,
      currency: 'USD',
      isEnabled: true,
      lastNotifiedPercent: 0,
      lastNotificationDate,
      createdAt: now,
      updatedAt: now,
    },
  });
}

describe('the weekly goal', () => {
  // Wednesday, Nov 18 2026; the week began on Sunday the 15th
  const wednesday = new Date(2026, 10, 18, 12, 0);
  const sunday = '2026-11-15';
  // Monday 2h and Tuesday 3h: $300 this week; Saturday the 14th's hour is last week's
  const week = [
    workedAt(new Date(2026, 10, 14, 9), 1, 'sat'),
    workedAt(new Date(2026, 10, 16, 9), 2, 'mon'),
    workedAt(new Date(2026, 10, 17, 9), 3, 'tue'),
  ];

  beforeEach(() => {
    window.localStorage.clear();
    mockNotify.mockClear();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(wednesday);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts the week's days since Sunday, and no day before it", () => {
    storeWeeklyGoal(1000, sunday);
    const { result } = renderHook(() => useGoalProgressMonitor('week', { sessions: week, tasks }), { wrapper });

    expect(result.current.enabled).toBe(true);
    expect(result.current.earned).toBeCloseTo(300, 5);
    expect(result.current.percent).toBeCloseTo(30, 5);
  });

  it('announces its milestones as the weekly goal, once a week, and keeps the week its target', async () => {
    storeWeeklyGoal(500, sunday);
    const { result } = renderHook(
      () => ({ progress: useGoalProgressMonitor('week', { sessions: week, tasks }), goals: useWeeklyGoals() }),
      { wrapper }
    );

    await waitFor(() => expect(result.current.goals.currentGoal?.lastNotifiedPercent).toBe(50));
    expect(mockNotify).toHaveBeenCalledWith({
      category: 'weeklyGoal',
      severity: 'success',
      title: 'Halfway to your weekly goal!',
      message: "You've earned $300.00 of your $500.00 weekly target. Keep up the great work!",
    });
    expect(result.current.goals.currentGoal?.lastNotificationDate).toBe(sunday);
    await waitFor(() => expect(result.current.goals.achievements).toHaveLength(1));
    expect(result.current.goals.achievements[0]).toMatchObject({ date: sunday, goalAmount: 500 });
    // The daily goal's records are untouched
    expect(readAppRecord(STORAGE_KEYS.DAILY_GOAL)).toBeUndefined();
  });

  it('starts over on a new week, without a notification on its first check', async () => {
    storeWeeklyGoal(500, '2026-11-08');
    const { result } = renderHook(
      () => ({ progress: useGoalProgressMonitor('week', { sessions: week, tasks }), goals: useWeeklyGoals() }),
      { wrapper }
    );

    await waitFor(() => expect(result.current.goals.currentGoal?.lastNotificationDate).toBe(sunday));
    // Then this week's 50% follows, once
    await waitFor(() => expect(result.current.goals.currentGoal?.lastNotifiedPercent).toBe(50));
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });
});

describe('nextGoalMilestone', () => {
  const at = (percent: number) => ({ percent, earned: percent, target: 100, currency: 'USD' });

  it('announces each tier once, as it is crossed', () => {
    expect(nextGoalMilestone(at(40), 0)).toBeNull();
    expect(nextGoalMilestone(at(55), 0)?.tier).toBe(50);
    expect(nextGoalMilestone(at(60), 50)).toBeNull();
    expect(nextGoalMilestone(at(80), 50)?.tier).toBe(75);
    expect(nextGoalMilestone(at(100), 75)?.title).toBe('Goal Achieved!');
    expect(nextGoalMilestone(at(110), 100)).toBeNull();
    expect(nextGoalMilestone(at(130), 100)?.title).toBe('Goal CRUSHED!');
    expect(nextGoalMilestone(at(200), EXCEEDED_TIER)).toBeNull();
  });

  it('sends only the highest tier on a jump, and "achieved" alone past 125%', () => {
    expect(nextGoalMilestone(at(90), 0)?.tier).toBe(75);
    const jump = nextGoalMilestone(at(140), 0);
    expect(jump?.title).toBe('Goal Achieved!');
    expect(jump?.tier).toBe(EXCEEDED_TIER);
  });

  it("treats an older build's 101 as exceeded already sent", () => {
    expect(nextGoalMilestone(at(150), 101)).toBeNull();
  });

  it("says the weekly goal's milestones are the week's", () => {
    expect(nextGoalMilestone(at(55), 0, 'week')?.title).toBe('Halfway to your weekly goal!');
    expect(nextGoalMilestone(at(80), 50, 'week')).toMatchObject({
      title: "You're 75% there this week!",
      body: "You've earned $80.00 of your $100.00 weekly target. Almost at your goal!",
    });
    expect(nextGoalMilestone(at(100), 75, 'week')).toMatchObject({
      title: 'Weekly Goal Achieved!',
      body: "Fantastic job! You've reached your weekly target of $100.00!",
    });
    expect(nextGoalMilestone(at(130), 100, 'week')).toMatchObject({
      title: 'Weekly Goal CRUSHED!',
      body: "Amazing! You've exceeded your weekly target by $30.00. You're on fire this week!",
    });
    // The daily goal's say what they always did
    expect(nextGoalMilestone(at(130), 100)?.body).toBe(
      "Amazing! You've exceeded your daily target by $30.00. You're on fire today!"
    );
  });

  it("formats amounts in the goal's currency", () => {
    const milestone = nextGoalMilestone({ percent: 50, earned: 50, target: 100, currency: 'EUR' }, 0);
    expect(milestone?.body).toContain('€50.00');
    expect(milestone?.body).toContain('€100.00');
  });
});

describe('goal notifications', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers({ toFake: ['Date'] });
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    vi.setSystemTime(noon);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('starts each day over, without a notification on its first check', async () => {
    mockNotify.mockClear();
    storeGoal(100, '2020-01-01');
    const { result } = renderHook(
      () => ({ progress: useGoalProgressMonitor('day', { sessions: runningFor(1), tasks }), goals: useDailyGoals() }),
      { wrapper }
    );
    await waitFor(() =>
      expect(result.current.goals.currentGoal?.lastNotificationDate).toBe(formatDateString(new Date()))
    );
  });

  it('saves a day as hit at its target, and exceeded past it', async () => {
    storeGoal(60);
    const today = formatDateString(new Date());
    const hit = renderHook(
      () => ({ progress: useGoalProgressMonitor('day', { sessions: runningFor(1), tasks }), goals: useDailyGoals() }),
      { wrapper }
    );
    await waitFor(() => expect(hit.result.current.goals.achievements.find(r => r.date === today)?.status).toBe('hit'));
    hit.unmount();

    storeGoal(60);
    const exceeded = renderHook(
      () => ({ progress: useGoalProgressMonitor('day', { sessions: runningFor(2), tasks }), goals: useDailyGoals() }),
      { wrapper }
    );
    await waitFor(() =>
      expect(exceeded.result.current.goals.achievements.find(r => r.date === today)?.status).toBe('exceeded')
    );
  });

  it("doesn't send a milestone again when its save fails and the goal goes back", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockNotify.mockClear();
    storeGoal(100);
    fakeBackend().call.mockImplementation(async (command: string) => {
      if (command === 'set_app_record') throw new Error('disk full');
      return undefined;
    });
    const { result } = renderHook(
      () => ({ progress: useGoalProgressMonitor('day', { sessions: runningFor(1), tasks }), goals: useDailyGoals() }),
      { wrapper }
    );
    await waitFor(() => expect(mockNotify).toHaveBeenCalledTimes(1));
    // The failed save left the stored goal as it was, and the page reads it again
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
      announceAppRecordsChange({ keys: [STORAGE_KEYS.DAILY_GOAL], conflict: false });
    });
    await waitFor(() => expect(result.current.goals.currentGoal?.lastNotifiedPercent).toBe(0));
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });

  it("doesn't send a milestone twice while the first one is still being saved", async () => {
    mockNotify.mockClear();
    const notify = mockNotify;
    storeGoal(100);

    const { rerender, result } = renderHook(
      ({ sessions }) => ({
        progress: useGoalProgressMonitor('day', { sessions, tasks }),
        goals: useDailyGoals(),
      }),
      { wrapper, initialProps: { sessions: runningFor(1) } }
    );
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));

    expect(notify).toHaveBeenCalledWith({
      category: 'goal',
      severity: 'success',
      title: 'Halfway to your goal!',
      message: expect.stringContaining('$60.00 of your $100.00'),
    });

    // New session data before the sent tier is saved
    rerender({ sessions: runningFor(1) });
    rerender({ sessions: runningFor(1) });
    expect(notify).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(result.current.goals.currentGoal?.lastNotifiedPercent).toBe(50));
    rerender({ sessions: runningFor(1) });
    expect(notify).toHaveBeenCalledTimes(1);
  });
});
