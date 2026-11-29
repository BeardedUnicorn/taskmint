/**
 * "Withdrawal ready": the reminders for the withdrawals scheduled from
 * Payouts' upcoming releases, each once on each device, when it's due.
 *
 * - Where the system can show a notification later (a phone), each is set
 *   as an alarm of its own, so it fires with the app closed. A scheduled
 *   withdrawal keeps its alarm's id while it lasts; the alarm is set again
 *   when its time or text changes, and taken back when the schedule goes
 *   (removed, or made by a withdrawal) or OS notifications are switched off.
 *   One the phone first hears of after it's due is shown right away.
 * - Elsewhere (a desktop, a browser) the app shows them itself, at their
 *   times and on every check after (each minute, and when the window comes
 *   back), so a computer that was asleep or closed then sends them once
 *   TaskMint runs.
 * - Where a phone can keep a notification up and the user asked for it
 *   (Settings → Notifications), the next scheduled withdrawal gets a
 *   persistent one instead of its reminder: from the chosen hours before,
 *   counting down to it, then saying it's ready until it's made. The system
 *   changes it at its times, so it does with the app closed too.
 * - None of this happens while the work logs and sessions are still loading,
 *   so the amount it says is never short.
 */

import { useEffect, useMemo } from 'react';
import { WITHDRAWAL_REMINDER_ID, WITHDRAWAL_REMINDER_SLOTS } from '@taskmint/contracts';
import { getBackend, type WithdrawalNotice } from '../backend';
import { useNotification } from '../contexts/NotificationContext';
import { useNotificationPreferences } from '../notifications/preferences';
import type { NotifyOptions } from '../notifications/types';
import { formatCents, formatWholeCents } from '../utils/payoutCalculator';
import { formatWeekdayDateTime } from '../utils/locale';
import { readLocal, writeLocal } from '../utils/localStore';
import { WithdrawalReminder } from '../utils/withdrawals';
import { usePayoutData } from './usePayoutData';

/** The reminders (`id@dueMs`) this device showed, or found their alarms had, latest last. */
export const WITHDRAWAL_REMINDER_SENT_KEY = 'withdrawalReminderSent';
/** The withdrawal notice this device last set (its JSON), or null for none. */
export const WITHDRAWAL_NOTICE_SENT_KEY = 'withdrawalNoticeSent';
/** The alarms this device set, by alarm id (`id@dueMs|text`), or null for none. */
export const WITHDRAWAL_REMINDER_ALARM_KEY = 'withdrawalReminderAlarm';
/** The alarms' ids, one per scheduled withdrawal: setting one again replaces it (a tap reports it, which says it's about Payouts). */
export const WITHDRAWAL_REMINDER_ALARM_IDS = Array.from(
  { length: WITHDRAWAL_REMINDER_SLOTS },
  (_, slot) => WITHDRAWAL_REMINDER_ID + slot
);

const CHECK_INTERVAL_MS = 60_000;
/** How many sent reminders are remembered: twice as many as can be scheduled. */
const SENT_KEPT = 2 * WITHDRAWAL_REMINDER_SLOTS;

const HOUR_MS = 3_600_000;

/**
 * "~$1,235", or null with no withdrawal recorded. Estimates in whole
 * dollars: they move with tracked time, and a phone's alarm or notice is
 * set again whenever the text changes.
 */
function reminderTotal({ amount }: WithdrawalReminder): string | null {
  if (amount === null) return null;
  return amount.estimatedCents > 0 ? `~${formatWholeCents(amount.totalCents)}` : formatCents(amount.totalCents);
}

/** "~$1,235 is ready to withdraw." */
export function withdrawalReminderMessage(reminder: WithdrawalReminder): string {
  const total = reminderTotal(reminder);
  return total === null ? 'The withdrawal you scheduled is ready.' : `${total} is ready to withdraw.`;
}

const TITLE = 'Withdrawal ready';

/** The persistent notification about `next`, from `hours` before it's due: "Fri, Dec 4, 9:00 PM · ~$270", then ready. */
export function withdrawalNotice(next: WithdrawalReminder, hours: number): WithdrawalNotice {
  const total = reminderTotal(next);
  const when = formatWeekdayDateTime(next.dueMs);
  return {
    showFromMs: next.dueMs - hours * HOUR_MS,
    dueMs: next.dueMs,
    upcoming: { title: 'Next withdrawal', body: total === null ? when : `${when} · ${total}` },
    ready: { title: TITLE, body: withdrawalReminderMessage(next) },
  };
}

/** A reminder as the effects need it. */
interface Due {
  id: string;
  /** `id@dueMs`: a moved reminder is a new one. */
  key: string;
  dueMs: number;
  message: string;
}

function reminderNotice(message: string): NotifyOptions {
  return {
    category: 'withdrawal',
    severity: 'success',
    title: TITLE,
    message,
    actions: [{ label: 'Open Payouts', view: 'payouts' }],
  };
}

/** The reminders sent, from before several could be scheduled too (one key). */
function readSent(): string[] {
  const stored = readLocal<unknown>(WITHDRAWAL_REMINDER_SENT_KEY, null);
  const keys = Array.isArray(stored) ? stored : [stored];
  return keys.filter((key): key is string => typeof key === 'string');
}

const writeSent = (keys: string[]) => writeLocal<unknown>(WITHDRAWAL_REMINDER_SENT_KEY, keys.slice(-SENT_KEPT), null);

type Alarms = Record<string, string>;

/** The alarms set, from before several could be scheduled too (one marker, for the first id). */
function readAlarms(): Alarms {
  const stored = readLocal<unknown>(WITHDRAWAL_REMINDER_ALARM_KEY, null);
  if (typeof stored === 'string') return { [WITHDRAWAL_REMINDER_ID]: stored };
  if (stored === null || typeof stored !== 'object') return {};
  return Object.fromEntries(Object.entries(stored).filter(([, marker]) => typeof marker === 'string'));
}

const writeAlarms = (alarms: Alarms) =>
  writeLocal<unknown>(WITHDRAWAL_REMINDER_ALARM_KEY, Object.keys(alarms).length > 0 ? alarms : null, null);

/** Forgets the alarm `alarmId` set as `marker` (it wasn't set), unless it's been set again since. */
function forgetAlarm(alarmId: number, marker: string) {
  const alarms = readAlarms();
  if (alarms[alarmId] !== marker) return;
  delete alarms[alarmId];
  writeAlarms(alarms);
}

/** The schedule an alarm was set for. */
const scheduleOf = (marker: string) => marker.slice(0, marker.indexOf('@'));

/** Each reminder's alarm id: the one it already has, or the lowest free one. */
function alarmIds(dues: Due[], alarms: Alarms): Map<string, number> {
  const ids = new Map<string, number>();
  for (const [alarmId, marker] of Object.entries(alarms)) {
    const id = scheduleOf(marker);
    if (dues.some(due => due.id === id) && !ids.has(id)) ids.set(id, Number(alarmId));
  }
  const taken = new Set(ids.values());
  const free = WITHDRAWAL_REMINDER_ALARM_IDS.filter(alarmId => !taken.has(alarmId));
  for (const due of dues) {
    if (!ids.has(due.id)) ids.set(due.id, free.shift() as number);
  }
  return ids;
}

export function useWithdrawalReminder(): void {
  const { reminders, isLoading } = usePayoutData();
  const { notify } = useNotification();
  const [{ desktopEnabled, withdrawalNotice: noticeWanted, withdrawalNoticeHours }] = useNotificationPreferences();
  const { schedule, cancel, setWithdrawalNotice } = getBackend().platform.notifications;
  const setsAlarms = Boolean(schedule && cancel);
  // The next one gets the persistent notice in place of its reminder
  const noticeOn = Boolean(setWithdrawalNotice) && desktopEnabled && noticeWanted && reminders.length > 0;
  const notice = noticeOn ? JSON.stringify(withdrawalNotice(reminders[0], withdrawalNoticeHours)) : null;

  // The same reminders are the same list, however often the numbers are worked out again
  const signature = JSON.stringify(
    reminders.slice(0, WITHDRAWAL_REMINDER_SLOTS).map(reminder => ({
      id: reminder.id,
      key: `${reminder.id}@${reminder.dueMs}`,
      dueMs: reminder.dueMs,
      message: withdrawalReminderMessage(reminder),
    }))
  );
  const dues = useMemo(() => JSON.parse(signature) as Due[], [signature]);

  // Shown by the app: each at its time, or on the first check after
  useEffect(() => {
    if (setsAlarms || isLoading || dues.length === 0) return;
    let timer: number | undefined;
    const check = () => {
      window.clearTimeout(timer);
      const now = Date.now();
      const sent = readSent();
      const ready = dues.filter(due => due.dueMs <= now && !sent.includes(due.key));
      if (ready.length > 0) {
        // Recorded first: a second check can't send them again
        writeSent([...sent, ...ready.map(due => due.key)]);
        for (const due of ready) notify(reminderNotice(due.message));
      }
      const waits = dues.filter(due => due.dueMs > now).map(due => due.dueMs - now);
      if (waits.length > 0) timer = window.setTimeout(check, Math.min(CHECK_INTERVAL_MS, ...waits));
    };

    check();
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [setsAlarms, isLoading, dues, notify]);

  // Set as the phone's alarms
  useEffect(() => {
    if (!schedule || !cancel || isLoading) return;
    const armed = readAlarms();
    const wanted = desktopEnabled ? dues.slice(noticeOn ? 1 : 0) : [];
    const ids = alarmIds(wanted, armed);
    const kept = new Set(ids.values());
    const alarms: Alarms = {};
    const takeBack = (alarmId: number) =>
      cancel(alarmId).catch(error => console.warn("Failed to take back the withdrawal's reminder:", error));

    // The alarms of schedules that went
    for (const alarmId of Object.keys(armed).map(Number)) {
      if (!kept.has(alarmId)) takeBack(alarmId);
    }

    const sent = readSent();
    const late: Due[] = [];
    for (const due of wanted) {
      const alarmId = ids.get(due.id) as number;
      const set = armed[alarmId] ?? null;
      if (due.dueMs <= Date.now()) {
        // Its alarm has gone off; one never set is shown now, and an alarm
        // set for another time is taken back
        if (set?.startsWith(`${due.key}|`)) {
          alarms[alarmId] = set;
          continue;
        }
        if (set !== null) takeBack(alarmId);
        if (!sent.includes(due.key)) late.push(due);
        continue;
      }

      const marker = `${due.key}|${due.message}`;
      alarms[alarmId] = marker;
      if (set === marker) continue;
      schedule({ id: alarmId, atMs: due.dueMs, kind: 'withdrawalReady', title: TITLE, body: due.message })
        .then(isSet => {
          if (!isSet) forgetAlarm(alarmId, marker);
        })
        .catch(error => {
          forgetAlarm(alarmId, marker);
          console.warn("Failed to set the withdrawal's reminder:", error);
        });
    }
    if (JSON.stringify(alarms) !== JSON.stringify(armed)) writeAlarms(alarms);
    if (late.length > 0) {
      writeSent([...sent, ...late.map(due => due.key)]);
      for (const due of late) notify(reminderNotice(due.message));
    }
  }, [schedule, cancel, isLoading, dues, desktopEnabled, noticeOn, notify]);

  // The phone's persistent notice, set again only when it changes
  useEffect(() => {
    if (!setWithdrawalNotice || isLoading) return;
    const sent = readLocal<string | null>(WITHDRAWAL_NOTICE_SENT_KEY, null);
    if (sent === notice) return;
    writeLocal<string | null>(WITHDRAWAL_NOTICE_SENT_KEY, notice, null);
    setWithdrawalNotice(notice === null ? null : (JSON.parse(notice) as WithdrawalNotice)).catch(error => {
      // Tried again next time
      writeLocal<string | null>(WITHDRAWAL_NOTICE_SENT_KEY, sent, null);
      console.warn("Failed to set the withdrawal's notification:", error);
    });
  }, [setWithdrawalNotice, isLoading, notice]);
}
