import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { NotificationPrefs } from '@taskmint/contracts';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_PREFERENCES_KEY,
  type NotificationPreferences,
  parseNotificationPreferences,
  useNotificationPreferences,
} from '../preferences';

/**
 * Every switch the backend reads (its NotificationPrefs, generated from the
 * Rust) is one the app keeps under the same name: a misspelt one would
 * quietly keep the backend's default. Checked by the compiler.
 */
type Unsent = Exclude<keyof NotificationPrefs, keyof NotificationPreferences>;
const everySwitchIsSent: [Unsent] extends [never] ? true : Unsent = true;

describe('notification preferences', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('defaults: system notifications on, sound off, backup successes off, summary at 18:00', () => {
    expect(DEFAULT_NOTIFICATION_PREFERENCES).toMatchObject({
      desktopEnabled: true,
      sound: false,
      goalMilestones: true,
      weeklyGoalMilestones: true,
      backupSuccess: false,
      dailySummary: true,
      dailySummaryTime: '18:00',
    });
    expect(everySwitchIsSent).toBe(true);
  });

  it('keeps the valid fields when one is bad', () => {
    const parsed = parseNotificationPreferences({ sound: true, dailySummaryTime: '25:99', goalMilestones: 'yes' });
    expect(parsed.sound).toBe(true);
    expect(parsed.dailySummaryTime).toBe('18:00');
    expect(parsed.goalMilestones).toBe(true);
    expect(parseNotificationPreferences(null)).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    // Not an object of fields at all (an array saved by mistake)
    expect(parseNotificationPreferences([true])).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
  });

  it("keeps a phone's withdrawal notice off, 12 hours ahead, until chosen, and only a listed lead time", () => {
    expect(DEFAULT_NOTIFICATION_PREFERENCES).toMatchObject({ withdrawalNotice: false, withdrawalNoticeHours: 12 });
    expect(parseNotificationPreferences({ withdrawalNotice: true, withdrawalNoticeHours: 48 })).toMatchObject({
      withdrawalNotice: true,
      withdrawalNoticeHours: 48,
    });
    expect(parseNotificationPreferences({ withdrawalNoticeHours: 5 }).withdrawalNoticeHours).toBe(12);
    expect(parseNotificationPreferences({ withdrawalNoticeHours: '24' }).withdrawalNoticeHours).toBe(12);
  });

  it('saves updates on top of what is stored', () => {
    const { result } = renderHook(() => useNotificationPreferences());
    act(() => result.current[1]({ sound: true }));
    act(() => result.current[1]({ dailySummaryTime: '17:30' }));

    expect(result.current[0]).toMatchObject({ sound: true, dailySummaryTime: '17:30' });
    expect(JSON.parse(localStorage.getItem(NOTIFICATION_PREFERENCES_KEY)!).data).toMatchObject({
      sound: true,
      dailySummaryTime: '17:30',
    });
  });
});
