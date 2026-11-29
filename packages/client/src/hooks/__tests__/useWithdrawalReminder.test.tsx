import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { PayoutDataContext } from '../usePayoutData';
import { createMockAmount, createMockPayoutData } from '../../__tests__/setup/payout-test-utils';
import { fakeBackend, installFakeBackendForTest } from '../../testing';
import { readLocal, writeLocal } from '../../utils/localStore';
import { NOTIFICATION_PREFERENCES_KEY } from '../../notifications/preferences';
import { WithdrawalReminder } from '../../utils/withdrawals';
import {
  WITHDRAWAL_NOTICE_SENT_KEY,
  WITHDRAWAL_REMINDER_ALARM_IDS,
  WITHDRAWAL_REMINDER_ALARM_KEY,
  WITHDRAWAL_REMINDER_SENT_KEY,
  useWithdrawalReminder,
  withdrawalNotice,
  withdrawalReminderMessage,
} from '../useWithdrawalReminder';

const mockNotify = vi.fn();
vi.mock('../../contexts/NotificationContext', () => ({
  useNotification: () => ({ notify: mockNotify }),
}));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DUE = new Date(2026, 10, 12, 18, 25).getTime();
const MESSAGE = '$1,234.50 is ready to withdraw.';
const [FIRST_ALARM, SECOND_ALARM] = WITHDRAWAL_REMINDER_ALARM_IDS;

const reminder = (overrides: Partial<WithdrawalReminder> = {}): WithdrawalReminder => ({
  id: 's1',
  releaseMs: DUE - HOUR,
  dueMs: DUE,
  isHeld: true,
  afterMs: null,
  nextOpensMs: DUE + 72 * HOUR,
  amount: createMockAmount({ actualCents: 123450 }),
  ...overrides,
});

const notice = (message = MESSAGE) => ({
  category: 'withdrawal',
  severity: 'success',
  title: 'Withdrawal ready',
  message,
  actions: [{ label: 'Open Payouts', view: 'payouts' }],
});

/**
 * The hook over payout data whose reminders are `shown.reminders`, still
 * loading while `shown.isLoading` (change them, then rerender).
 */
function renderReminder(initial: WithdrawalReminder[], isLoading = false) {
  const shown = { reminders: initial, isLoading };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PayoutDataContext.Provider
      value={createMockPayoutData({ reminders: shown.reminders, isLoading: shown.isLoading })}
    >
      {children}
    </PayoutDataContext.Provider>
  );
  return { shown, ...renderHook(() => useWithdrawalReminder(), { wrapper }) };
}

/** A desktop or a browser: nothing can be set for later, so the app shows it. */
const onADesktop = () => installFakeBackendForTest({ without: ['laterNotifications'] });

const sent = () => readLocal<unknown>(WITHDRAWAL_REMINDER_SENT_KEY, null);
const alarms = () => readLocal<unknown>(WITHDRAWAL_REMINDER_ALARM_KEY, null);

describe('withdrawalReminderMessage', () => {
  it('says how much is ready, estimates in whole dollars', () => {
    expect(withdrawalReminderMessage(reminder())).toBe(MESSAGE);
    expect(
      withdrawalReminderMessage(reminder({ amount: createMockAmount({ actualCents: 100000, estimatedCents: 3456 }) }))
    ).toBe('~$1,035 is ready to withdraw.');
    expect(withdrawalReminderMessage(reminder({ amount: null }))).toBe('The withdrawal you scheduled is ready.');
  });
});

describe('useWithdrawalReminder', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockNotify.mockClear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('where the app shows it', () => {
    it('sends it once, at its time', () => {
      onADesktop();
      vi.setSystemTime(DUE - 90_000);
      renderReminder([reminder()]);
      act(() => {
        vi.advanceTimersByTime(MINUTE);
      });
      expect(mockNotify).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      expect(mockNotify).toHaveBeenCalledTimes(1);
      expect(mockNotify).toHaveBeenCalledWith(notice());
      expect(sent()).toEqual([`s1@${DUE}`]);

      act(() => {
        vi.advanceTimersByTime(5 * MINUTE);
        window.dispatchEvent(new Event('focus'));
      });
      expect(mockNotify).toHaveBeenCalledTimes(1);
    });

    it('sends each scheduled withdrawal at its own time', () => {
      onADesktop();
      vi.setSystemTime(DUE - MINUTE);
      renderReminder([reminder(), reminder({ id: 's2', dueMs: DUE + HOUR, amount: null })]);
      act(() => {
        vi.advanceTimersByTime(2 * MINUTE);
      });
      expect(mockNotify).toHaveBeenCalledTimes(1);
      expect(mockNotify).toHaveBeenLastCalledWith(notice());

      act(() => {
        vi.advanceTimersByTime(HOUR);
      });
      expect(mockNotify).toHaveBeenCalledTimes(2);
      expect(mockNotify).toHaveBeenLastCalledWith(notice('The withdrawal you scheduled is ready.'));
      expect(sent()).toEqual([`s1@${DUE}`, `s2@${DUE + HOUR}`]);
    });

    it('sends it late once TaskMint runs again, and not twice', () => {
      onADesktop();
      vi.setSystemTime(DUE + HOUR);
      const first = renderReminder([reminder()]);
      expect(mockNotify).toHaveBeenCalledTimes(1);
      first.unmount();

      renderReminder([reminder()]);
      expect(mockNotify).toHaveBeenCalledTimes(1);
    });

    it('remembers one sent before several could be scheduled, and a few at most', () => {
      onADesktop();
      vi.setSystemTime(DUE + HOUR);
      writeLocal<unknown>(WITHDRAWAL_REMINDER_SENT_KEY, `s1@${DUE}`, null);
      renderReminder([reminder()]);
      expect(mockNotify).not.toHaveBeenCalled();

      const many = Array.from({ length: 25 }, (_, i) => `old${i}@${DUE}`);
      writeLocal<unknown>(WITHDRAWAL_REMINDER_SENT_KEY, [...many, 7], null);
      renderReminder([reminder({ id: 's9' })]);
      expect(sent()).toEqual([...many.slice(-19), `s9@${DUE}`]);
    });

    it('waits for the numbers to load before sending a late one', () => {
      onADesktop();
      vi.setSystemTime(DUE + HOUR);
      const { shown, rerender } = renderReminder([reminder({ amount: createMockAmount() })], true);
      expect(mockNotify).not.toHaveBeenCalled();
      expect(sent()).toBeNull();

      shown.reminders = [reminder()];
      shown.isLoading = false;
      rerender();
      expect(mockNotify).toHaveBeenCalledTimes(1);
      expect(mockNotify).toHaveBeenCalledWith(notice());
    });

    it('sends it when the computer wakes after its time', () => {
      onADesktop();
      vi.setSystemTime(DUE - HOUR);
      renderReminder([reminder()]);
      // Asleep: the clock moves on without the timers
      vi.setSystemTime(DUE + HOUR);
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(mockNotify).toHaveBeenCalledWith(notice());
    });

    it('sends nothing for a reminder removed before its time, nor without one', () => {
      onADesktop();
      vi.setSystemTime(DUE - MINUTE);
      const { shown, rerender } = renderReminder([reminder()]);
      shown.reminders = [];
      rerender();
      act(() => {
        vi.advanceTimersByTime(2 * MINUTE);
      });
      expect(mockNotify).not.toHaveBeenCalled();
    });

    it('sends a moved reminder again at its new time', () => {
      onADesktop();
      vi.setSystemTime(DUE + MINUTE);
      const { shown, rerender } = renderReminder([reminder()]);
      expect(mockNotify).toHaveBeenCalledTimes(1);

      shown.reminders = [reminder({ dueMs: DUE + HOUR })];
      rerender();
      act(() => {
        vi.advanceTimersByTime(HOUR);
      });
      expect(mockNotify).toHaveBeenCalledTimes(2);
    });
  });

  describe("where it's a phone's alarm", () => {
    const alarm = { id: FIRST_ALARM, atMs: DUE, kind: 'withdrawalReady', title: 'Withdrawal ready' };

    beforeEach(() => {
      vi.setSystemTime(DUE - 24 * HOUR);
      fakeBackend().platform.notifications.schedule.mockResolvedValue(true);
    });

    it('has an alarm id for each withdrawal that can be scheduled, before the long-run one', () => {
      expect(WITHDRAWAL_REMINDER_ALARM_IDS).toEqual([4100, 4101, 4102, 4103, 4104, 4105, 4106, 4107, 4108, 4109]);
    });

    it('sets it for its time, again when its text changes, and takes it back when it goes', async () => {
      const { schedule, cancel } = fakeBackend().platform.notifications;
      const { shown, rerender } = renderReminder([reminder()]);
      expect(schedule).toHaveBeenCalledWith({ ...alarm, body: MESSAGE });
      expect(alarms()).toEqual({ [FIRST_ALARM]: `s1@${DUE}|${MESSAGE}` });

      // The same alarm isn't set twice, nor again when the app starts over
      shown.reminders = [reminder()];
      rerender();
      renderReminder([reminder()]).unmount();
      expect(schedule).toHaveBeenCalledTimes(1);

      shown.reminders = [reminder({ amount: createMockAmount({ actualCents: 200000 }) })];
      rerender();
      expect(schedule).toHaveBeenLastCalledWith({ ...alarm, body: '$2,000.00 is ready to withdraw.' });

      shown.reminders = [];
      rerender();
      expect(cancel).toHaveBeenCalledWith(FIRST_ALARM);
      expect(alarms()).toBeNull();
      // Nothing left to take back when the app starts over
      renderReminder([]);
      expect(cancel).toHaveBeenCalledTimes(1);
      await act(async () => {});
      expect(mockNotify).not.toHaveBeenCalled();
    });

    it('sets one for each scheduled withdrawal, each keeping its alarm while it lasts', () => {
      const { schedule, cancel } = fakeBackend().platform.notifications;
      const second = reminder({ id: 's2', dueMs: DUE + 72 * HOUR });
      const { shown, rerender } = renderReminder([reminder(), second]);
      expect(schedule).toHaveBeenCalledTimes(2);
      expect(schedule).toHaveBeenCalledWith({ ...alarm, body: MESSAGE });
      expect(schedule).toHaveBeenCalledWith({ ...alarm, id: SECOND_ALARM, atMs: DUE + 72 * HOUR, body: MESSAGE });

      // The first is made: its alarm goes, the second keeps its own
      shown.reminders = [second];
      rerender();
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledWith(FIRST_ALARM);
      expect(schedule).toHaveBeenCalledTimes(2);

      // A new one gets the lowest free alarm
      shown.reminders = [second, reminder({ id: 's3', dueMs: DUE + 144 * HOUR })];
      rerender();
      expect(schedule).toHaveBeenLastCalledWith({ ...alarm, atMs: DUE + 144 * HOUR, body: MESSAGE });
      expect(alarms()).toEqual({
        [FIRST_ALARM]: `s3@${DUE + 144 * HOUR}|${MESSAGE}`,
        [SECOND_ALARM]: `s2@${DUE + 72 * HOUR}|${MESSAGE}`,
      });
    });

    it('keeps one alarm for a withdrawal set twice, and reads only the alarms it set', () => {
      const { schedule, cancel } = fakeBackend().platform.notifications;
      const marker = `s1@${DUE}|${MESSAGE}`;
      writeLocal<unknown>(
        WITHDRAWAL_REMINDER_ALARM_KEY,
        { [FIRST_ALARM]: marker, [SECOND_ALARM]: marker, 4102: 5 },
        null
      );
      renderReminder([reminder()]);
      expect(cancel).toHaveBeenCalledWith(SECOND_ALARM);
      expect(schedule).not.toHaveBeenCalled();
      expect(alarms()).toEqual({ [FIRST_ALARM]: marker });

      // Anything else stored is no alarms
      writeLocal<unknown>(WITHDRAWAL_REMINDER_ALARM_KEY, 7, null);
      renderReminder([reminder()]);
      expect(schedule).toHaveBeenCalledTimes(1);
    });

    it('leaves the alarm alone while the numbers load, then sets it once', () => {
      const { schedule, cancel } = fakeBackend().platform.notifications;
      // Set before several could be scheduled
      writeLocal<unknown>(WITHDRAWAL_REMINDER_ALARM_KEY, `s1@${DUE}|${MESSAGE}`, null);
      const { shown, rerender } = renderReminder([reminder({ amount: createMockAmount() })], true);
      expect(cancel).not.toHaveBeenCalled();
      expect(schedule).not.toHaveBeenCalled();
      expect(alarms()).toBe(`s1@${DUE}|${MESSAGE}`);

      shown.reminders = [reminder({ amount: createMockAmount({ actualCents: 200000 }) })];
      shown.isLoading = false;
      rerender();
      expect(schedule).toHaveBeenCalledTimes(1);
      expect(schedule).toHaveBeenCalledWith({ ...alarm, body: '$2,000.00 is ready to withdraw.' });
    });

    it("takes it back when OS notifications are switched off, and sets it again when they're on", () => {
      const { schedule, cancel } = fakeBackend().platform.notifications;
      renderReminder([reminder()]);
      act(() => writeLocal(NOTIFICATION_PREFERENCES_KEY, { desktopEnabled: false }, {}));
      expect(cancel).toHaveBeenCalledWith(FIRST_ALARM);

      act(() => writeLocal(NOTIFICATION_PREFERENCES_KEY, { desktopEnabled: true }, {}));
      expect(schedule).toHaveBeenCalledTimes(2);
    });

    it("tries again next time when the alarm wasn't set", async () => {
      const { schedule } = fakeBackend().platform.notifications;
      schedule.mockResolvedValueOnce(false);
      renderReminder([reminder()]);
      await act(async () => {});
      expect(alarms()).toBeNull();

      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      schedule.mockRejectedValueOnce('no permission');
      renderReminder([reminder({ id: 's2' })]);
      await act(async () => {});
      expect(alarms()).toBeNull();
      expect(warn).toHaveBeenCalledWith("Failed to set the withdrawal's reminder:", 'no permission');
    });

    it('keeps an alarm set again before the one before it failed', async () => {
      const { schedule } = fakeBackend().platform.notifications;
      let fail = (_set: boolean) => {};
      schedule.mockReturnValueOnce(
        new Promise<boolean>(resolve => {
          fail = resolve;
        })
      );
      const { shown, rerender } = renderReminder([reminder()]);
      shown.reminders = [reminder({ amount: createMockAmount({ actualCents: 200000 }) })];
      rerender();
      await act(async () => fail(false));
      expect(alarms()).toEqual({ [FIRST_ALARM]: `s1@${DUE}|$2,000.00 is ready to withdraw.` });
    });

    it('reports an alarm it failed to take back', async () => {
      const { cancel } = fakeBackend().platform.notifications;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      cancel.mockRejectedValueOnce('gone');
      writeLocal<unknown>(WITHDRAWAL_REMINDER_ALARM_KEY, { [FIRST_ALARM]: `s1@${DUE}|${MESSAGE}` }, null);
      renderReminder([]);
      await act(async () => {});
      expect(warn).toHaveBeenCalledWith("Failed to take back the withdrawal's reminder:", 'gone');
    });

    it('shows one it first hears of after its time, once', () => {
      vi.setSystemTime(DUE + HOUR);
      const { schedule } = fakeBackend().platform.notifications;
      const { rerender } = renderReminder([reminder()]);
      expect(schedule).not.toHaveBeenCalled();
      expect(mockNotify).toHaveBeenCalledWith(notice());

      rerender();
      // Nor again when the app starts over
      renderReminder([reminder()]).unmount();
      expect(mockNotify).toHaveBeenCalledTimes(1);
    });

    it('takes back the alarm of a reminder replaced by one already due', () => {
      const { cancel } = fakeBackend().platform.notifications;
      writeLocal<unknown>(WITHDRAWAL_REMINDER_ALARM_KEY, { [FIRST_ALARM]: `s1@${DUE + 2 * HOUR}|${MESSAGE}` }, null);
      vi.setSystemTime(DUE + HOUR);
      renderReminder([reminder({ id: 's2' })]);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledWith(FIRST_ALARM);
      expect(alarms()).toBeNull();
      expect(mockNotify).toHaveBeenCalledTimes(1);
      expect(mockNotify).toHaveBeenCalledWith(notice());
    });

    it('leaves one whose alarm already went off, after the others change too', () => {
      const second = `s2@${DUE + 72 * HOUR}|${MESSAGE}`;
      writeLocal<unknown>(
        WITHDRAWAL_REMINDER_ALARM_KEY,
        { [FIRST_ALARM]: `s1@${DUE}|${MESSAGE}`, [SECOND_ALARM]: second },
        null
      );
      vi.setSystemTime(DUE + 73 * HOUR);
      // The first was made; the second went off with the app closed
      renderReminder([reminder({ id: 's2', dueMs: DUE + 72 * HOUR, amount: createMockAmount({ actualCents: 5 }) })]);
      expect(mockNotify).not.toHaveBeenCalled();
      expect(fakeBackend().platform.notifications.cancel).toHaveBeenCalledTimes(1);
      expect(fakeBackend().platform.notifications.cancel).toHaveBeenCalledWith(FIRST_ALARM);
      expect(alarms()).toEqual({ [SECOND_ALARM]: second });
    });
  });

  describe("where it's a phone's persistent notice", () => {
    const later = reminder({ id: 's2', dueMs: DUE + 72 * HOUR });
    const notice = (next = reminder(), hours = 12) => withdrawalNotice(next, hours);
    const noticeOn = (updates = {}) =>
      act(() => writeLocal(NOTIFICATION_PREFERENCES_KEY, { withdrawalNotice: true, ...updates }, {}));

    beforeEach(() => {
      vi.setSystemTime(DUE - 24 * HOUR);
      fakeBackend().platform.notifications.schedule.mockResolvedValue(true);
    });

    it('counts down to the next withdrawal from the chosen hours before, then says it is ready', () => {
      expect(notice()).toEqual({
        showFromMs: DUE - 12 * HOUR,
        dueMs: DUE,
        upcoming: { title: 'Next withdrawal', body: 'Thu, Nov 12, 6:25 PM · $1,234.50' },
        ready: { title: 'Withdrawal ready', body: MESSAGE },
      });
      // With no withdrawal recorded there's no amount to say
      expect(notice(reminder({ amount: null }), 1)).toMatchObject({
        showFromMs: DUE - HOUR,
        upcoming: { body: 'Thu, Nov 12, 6:25 PM' },
        ready: { body: 'The withdrawal you scheduled is ready.' },
      });
    });

    it('sets it for the next one in place of its reminder, once, and leaves the later ones theirs', () => {
      const { schedule, setWithdrawalNotice } = fakeBackend().platform.notifications;
      noticeOn({ withdrawalNoticeHours: 24 });
      const { rerender } = renderReminder([reminder(), later]);
      expect(setWithdrawalNotice).toHaveBeenCalledTimes(1);
      expect(setWithdrawalNotice).toHaveBeenCalledWith(notice(reminder(), 24));
      expect(readLocal(WITHDRAWAL_NOTICE_SENT_KEY, null)).toBe(JSON.stringify(notice(reminder(), 24)));
      // The later one keeps its reminder; the next one has none
      expect(schedule).toHaveBeenCalledTimes(1);
      expect(schedule).toHaveBeenCalledWith(expect.objectContaining({ id: FIRST_ALARM, atMs: DUE + 72 * HOUR }));

      rerender();
      renderReminder([reminder(), later]).unmount();
      expect(setWithdrawalNotice).toHaveBeenCalledTimes(1);
    });

    it("takes back the next one's reminder when it's switched on, and gives it back when it's off", async () => {
      const { schedule, cancel, setWithdrawalNotice } = fakeBackend().platform.notifications;
      renderReminder([reminder()]);
      expect(schedule).toHaveBeenCalledTimes(1);
      expect(setWithdrawalNotice).not.toHaveBeenCalled();

      noticeOn();
      expect(cancel).toHaveBeenCalledWith(FIRST_ALARM);
      expect(setWithdrawalNotice).toHaveBeenLastCalledWith(notice());

      act(() => writeLocal(NOTIFICATION_PREFERENCES_KEY, { withdrawalNotice: false }, {}));
      expect(setWithdrawalNotice).toHaveBeenLastCalledWith(null);
      expect(readLocal(WITHDRAWAL_NOTICE_SENT_KEY, null)).toBeNull();
      expect(schedule).toHaveBeenCalledTimes(2);
      await act(async () => {});
    });

    it('takes it down with system notifications off, and once the last withdrawal is made', () => {
      const { setWithdrawalNotice } = fakeBackend().platform.notifications;
      noticeOn();
      const { shown, rerender } = renderReminder([reminder()]);
      act(() => writeLocal(NOTIFICATION_PREFERENCES_KEY, { withdrawalNotice: true, desktopEnabled: false }, {}));
      expect(setWithdrawalNotice).toHaveBeenLastCalledWith(null);

      noticeOn({ desktopEnabled: true });
      expect(setWithdrawalNotice).toHaveBeenLastCalledWith(notice());
      shown.reminders = [];
      rerender();
      expect(setWithdrawalNotice).toHaveBeenLastCalledWith(null);
      expect(setWithdrawalNotice).toHaveBeenCalledTimes(4);
    });

    it('moves on to the next one, and follows a new amount', () => {
      const { setWithdrawalNotice } = fakeBackend().platform.notifications;
      noticeOn();
      const { shown, rerender } = renderReminder([reminder(), later]);
      shown.reminders = [reminder({ amount: createMockAmount({ actualCents: 200000 }) }), later];
      rerender();
      expect(setWithdrawalNotice).toHaveBeenLastCalledWith(
        expect.objectContaining({ upcoming: { title: 'Next withdrawal', body: 'Thu, Nov 12, 6:25 PM · $2,000.00' } })
      );
      shown.reminders = [later];
      rerender();
      expect(setWithdrawalNotice).toHaveBeenLastCalledWith(notice(later));
    });

    it('waits for the numbers to load, and sends nothing when there was nothing to take down', () => {
      const { setWithdrawalNotice } = fakeBackend().platform.notifications;
      noticeOn();
      const { shown, rerender } = renderReminder([reminder({ amount: createMockAmount() })], true);
      renderReminder([]);
      expect(setWithdrawalNotice).not.toHaveBeenCalled();

      shown.isLoading = false;
      rerender();
      expect(setWithdrawalNotice).toHaveBeenCalledTimes(1);
    });

    it('tries again next time when it could not be set', async () => {
      const { setWithdrawalNotice } = fakeBackend().platform.notifications;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      setWithdrawalNotice.mockRejectedValueOnce('no plugin');
      noticeOn();
      renderReminder([reminder()]).unmount();
      await act(async () => {});
      expect(warn).toHaveBeenCalledWith("Failed to set the withdrawal's notification:", 'no plugin');
      expect(readLocal(WITHDRAWAL_NOTICE_SENT_KEY, null)).toBeNull();

      renderReminder([reminder()]);
      expect(setWithdrawalNotice).toHaveBeenCalledTimes(2);
    });
  });
});
