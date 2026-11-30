/**
 * The goal milestone alarms a phone set this period (today, or this week for
 * the weekly goal), so the app doesn't announce a milestone again that an
 * alarm already did.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ALARM_SLACK_MS, GOAL_ALARMS_KEYS, goalAlarmAnnounced, noteGoalAlarm } from '../goalAlarms';
import { readLocal } from '../localStore';

// A Friday
const NOW = new Date(2026, 10, 13, 14, 0).getTime();
const HOUR = 3_600_000;

beforeEach(() => {
  localStorage.clear();
});

describe('goal alarms', () => {
  it("counts a milestone announced once its alarm's time comes (or nearly)", () => {
    noteGoalAlarm('day', 50, NOW + HOUR, NOW);
    expect(goalAlarmAnnounced('day', 50, NOW)).toBe(false);
    expect(goalAlarmAnnounced('day', 50, NOW + HOUR - ALARM_SLACK_MS)).toBe(true);
    expect(goalAlarmAnnounced('day', 50, NOW + 2 * HOUR)).toBe(true);
    expect(goalAlarmAnnounced('day', 75, NOW + 2 * HOUR)).toBe(false);
  });

  it('forgets an alarm taken back before it went off, but not one that did', () => {
    noteGoalAlarm('day', 50, NOW - HOUR, NOW - 2 * HOUR);
    noteGoalAlarm('day', 75, NOW + HOUR, NOW);
    noteGoalAlarm('day', 50, null, NOW);
    noteGoalAlarm('day', 75, null, NOW);
    noteGoalAlarm('day', 100, null, NOW);
    expect(goalAlarmAnnounced('day', 50, NOW)).toBe(true);
    expect(goalAlarmAnnounced('day', 75, NOW + 2 * HOUR)).toBe(false);
  });

  it("starts each day over, and reads nothing it can't", () => {
    noteGoalAlarm('day', 50, NOW, NOW);
    expect(goalAlarmAnnounced('day', 50, NOW + 24 * HOUR)).toBe(false);
    localStorage.setItem(GOAL_ALARMS_KEYS.day, 'not json');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(goalAlarmAnnounced('day', 50, NOW)).toBe(false);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("keeps the weekly goal's alarms apart, for the whole week", () => {
    noteGoalAlarm('week', 50, NOW + HOUR, NOW);
    expect(goalAlarmAnnounced('day', 50, NOW + 2 * HOUR)).toBe(false);
    // Saturday: the same week
    expect(goalAlarmAnnounced('week', 50, NOW + 24 * HOUR)).toBe(true);
    // Sunday: a new week
    expect(goalAlarmAnnounced('week', 50, NOW + 48 * HOUR)).toBe(false);
    expect(readLocal(GOAL_ALARMS_KEYS.week, null)).toMatchObject({ date: '2026-11-08' });
  });
});
