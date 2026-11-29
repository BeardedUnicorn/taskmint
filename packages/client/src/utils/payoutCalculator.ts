/**
 * Payout Calculator
 *
 * Merges the imported work-log ledger (authoritative cents) with tracked
 * sessions (rate-based estimates for time not imported yet) into per-day
 * cells, and derives the Payouts page aggregates. Money earned on workDay D
 * becomes available on D + fundsReleaseDays; site statuses are informational
 * only.
 */

import dayjs from 'dayjs';
import { Task } from '../types/task';
import { TaskSession, TimerInstance, TimerState } from '../types/timer';
import { WORKLOG_IMPORT_SOURCE, WorkLogEntry } from '../types/workLog';
import { formatDateString, parseDateStringLocal } from './dateHelpers';
import { effectiveMinutes } from './workLogImport';
import { getInstanceDateString, getInstanceElapsedMs, getTimersOnDate, instanceTaskId } from './timerHelpers';
import { earningsForMs, instanceRate } from './earnings';
import { formatCurrency } from './formatters';
import { formattingLocale } from './locale';

export interface PayoutDayCell {
  workDay: string;
  taskId: string;
  taskName: string;
  /** Imported cents: timed entries (when any exist) plus workLog entries. */
  actualCents: number;
  /**
   * Rate-based estimate: the day's tracked time, or with a timed import the
   * time tracked after it (estimatedTimers).
   */
  estimatedCents: number;
  trackedMs: number;
  importedMinutes: number;
  /** Distinct site statuses on the day's entries, informational. */
  statuses: string[];
  /** workDay + fundsReleaseDays (local calendar days). */
  releaseDay: string;
  /** Formatted release time (e.g. "2:30 PM"). */
  releaseTime?: string;
  /** ISO timestamp of release (for exact sorting). */
  releaseIso?: string;
  /** Its money is an estimate: tracked time with no timed import. */
  isEstimate: boolean;
  /**
   * With a timed import: when the site's reported time ends (its latest
   * report). Tracked time begun from then on is estimated on top of it
   * (Infinity: a report time that can't be read covers all of it).
   */
  importedUntilMs?: number;
  /**
   * With a timed import and an estimate beside it: the estimate's release,
   * the release days after its last timer. The cell's own release is the
   * import's.
   */
  estimateRelease?: PayoutRelease;
  /** Imported cents with status 'Untransferred'. */
  untransferredCents: number;
  /** Imported cents with status 'Paid'. */
  paidCents: number;
}

/** When money is released: the day, its time ("2:30 PM") and the exact instant. */
export interface PayoutRelease {
  releaseDay: string;
  releaseTime: string;
  releaseIso: string;
}

export function isUntransferred(status?: string | null): boolean {
  return typeof status === 'string' && status.trim().toLowerCase() === 'untransferred';
}

export function isPaid(status?: string | null): boolean {
  return typeof status === 'string' && status.trim().toLowerCase() === 'paid';
}

function addDays(dateStr: string, days: number): string {
  return formatDateString(dayjs(parseDateStringLocal(dateStr)).add(days, 'day').toDate());
}

function isValidCreatedAtForWorkDay(createdAtIso: string, workDay: string): boolean {
  const createdMs = Date.parse(createdAtIso);
  if (Number.isNaN(createdMs)) return false;
  const workDayMs = parseDateStringLocal(workDay).getTime();
  const diffMs = createdMs - workDayMs;
  return diffMs >= -86_400_000 && diffMs <= 3 * 86_400_000;
}

/**
 * When a timer's work was last done: its end, the moment it was paused (its
 * money stands still from then, so its release does too), or now while it runs.
 */
function instanceLastWorkedMs(instance: TimerInstance, nowMs: number): number {
  if (instance.endTime) return new Date(instance.endTime).getTime();
  const pausedMs =
    instance.state === TimerState.paused && instance.pausedAt ? new Date(instance.pausedAt).getTime() : Number.NaN;
  return Number.isNaN(pausedMs) ? nowMs : pausedMs;
}

function cellKey(taskId: string, workDay: string): string {
  return `${taskId} ${workDay}`;
}

/** The release of money last worked for at `ms`: the release days later. */
function releaseAfter(ms: number | string, fundsReleaseDays: number): PayoutRelease {
  const release = dayjs(ms).add(fundsReleaseDays, 'day');
  return {
    releaseDay: formatDateString(release.toDate()),
    releaseTime: release.local().format('h:mm A'),
    releaseIso: release.toISOString(),
  };
}

/** When a (task, day)'s imported time ends: its latest report, or Infinity when one can't be read. */
function importedUntil(timed: WorkLogEntry[]): number {
  const reported = timed.map(entry => Date.parse(entry.createdAt));
  return reported.some(Number.isNaN) ? Number.POSITIVE_INFINITY : Math.max(...reported);
}

/**
 * Whether a timer begun at `startMs` in `session` (null: one not begun yet)
 * adds an estimate to its (task, day)'s money. Always, without a timed
 * import (`importedUntilMs` undefined). With one, the site's amount stands
 * for the time it reported, which ends at its latest report: only tracked
 * time begun from then on adds to it. Never the import's own session, nor a
 * timer it covers that stayed beside it (an import leaves a day alone while
 * a timer runs on it).
 */
export function earnsEstimate(
  startMs: number,
  session: Pick<TaskSession, 'source'> | null,
  importedUntilMs: number | undefined
): boolean {
  if (importedUntilMs === undefined) return true;
  return session?.source !== WORKLOG_IMPORT_SOURCE && startMs >= importedUntilMs;
}

/** A timer, with the session it's in. */
export interface SessionTimer {
  session: TaskSession;
  instance: TimerInstance;
}

/** A task's timers on a day whose time adds an estimate to the day's money (earnsEstimate). */
export function estimatedTimers(
  sessions: TaskSession[],
  taskId: string,
  workDay: string,
  importedUntilMs: number | undefined
): SessionTimer[] {
  const timers: SessionTimer[] = [];
  for (const session of sessions) {
    for (const instance of getTimersOnDate(session, workDay)) {
      if (instanceTaskId(instance, session) !== taskId) continue;
      if (!earnsEstimate(new Date(instance.startTime).getTime(), session, importedUntilMs)) continue;
      timers.push({ session, instance });
    }
  }
  return timers;
}

/**
 * Build one cell per (task, local day) across the ledger and the tracked
 * sessions. Rule per cell: a timed import's cents are the day's actual money
 * for the time it reported; tracked time × each timer's rate (see
 * utils/earnings) is shown as an estimate, for the whole day without a timed
 * import and for the time tracked after it with one (earnsEstimate). workLog
 * (no-time) cents always count as actuals on their day. Cells with no money
 * and no tracked time are dropped.
 */
export function buildPayoutCells(
  entries: WorkLogEntry[],
  sessions: TaskSession[],
  tasks: Task[],
  fundsReleaseDays: number,
  nowMs: number
): PayoutDayCell[] {
  const taskById = new Map(tasks.map(t => [t.id, t]));
  const keys = new Map<string, { taskId: string; workDay: string; ledgerTaskName?: string }>();

  for (const entry of entries) {
    const key = cellKey(entry.taskId, entry.workDay);
    if (!keys.has(key)) {
      keys.set(key, { taskId: entry.taskId, workDay: entry.workDay, ledgerTaskName: entry.taskName });
    }
  }
  for (const session of sessions) {
    for (const instance of session.timerInstances) {
      const workDay = getInstanceDateString(instance, session.date);
      if (!workDay) continue;
      const taskId = instanceTaskId(instance, session);
      const key = cellKey(taskId, workDay);
      if (!keys.has(key)) {
        keys.set(key, { taskId, workDay });
      }
    }
  }

  const cells: PayoutDayCell[] = [];
  for (const { taskId, workDay, ledgerTaskName } of keys.values()) {
    const forKey = entries.filter(e => e.taskId === taskId && e.workDay === workDay);
    const timed = forKey.filter(e => e.kind === 'timed');
    const workLogCents = forKey.filter(e => e.kind === 'workLog').reduce((sum, e) => sum + e.amountCents, 0);
    const timedCents = timed.reduce((sum, e) => sum + e.amountCents, 0);
    const importedMinutes = timed.reduce((sum, e) => sum + effectiveMinutes(e), 0);

    const hasTimedImport = timed.length > 0;
    const importedUntilMs = hasTimedImport ? importedUntil(timed) : undefined;

    let trackedMs = 0;
    for (const session of sessions) {
      for (const instance of getTimersOnDate(session, workDay)) {
        if (instanceTaskId(instance, session) === taskId) trackedMs += getInstanceElapsedMs(instance, nowMs);
      }
    }
    // Each timer earns at its own rate, so a task rate changed later doesn't
    // move an earlier day's estimate.
    const estimated = estimatedTimers(sessions, taskId, workDay, importedUntilMs);
    let estimatedDollars = 0;
    let lastWorkedMs: number | null = null;
    for (const { session, instance } of estimated) {
      estimatedDollars += earningsForMs(getInstanceElapsedMs(instance, nowMs), instanceRate(instance, session, tasks));
      const workedMs = instanceLastWorkedMs(instance, nowMs);
      if (lastWorkedMs === null || workedMs > lastWorkedMs) lastWorkedMs = workedMs;
    }

    const task = taskById.get(taskId);
    const estimatedCents = Math.round(estimatedDollars * 100);
    const actualCents = (hasTimedImport ? timedCents : 0) + workLogCents;

    if (actualCents === 0 && estimatedCents === 0 && trackedMs === 0 && forKey.length === 0) {
      continue;
    }

    const untransferredTimedCents = timed
      .filter(e => isUntransferred(e.status))
      .reduce((sum, e) => sum + e.amountCents, 0);
    const untransferredWorkLogCents = forKey
      .filter(e => e.kind === 'workLog' && isUntransferred(e.status))
      .reduce((sum, e) => sum + e.amountCents, 0);
    const untransferredCents = (hasTimedImport ? untransferredTimedCents : 0) + untransferredWorkLogCents;

    const paidTimedCents = timed.filter(e => isPaid(e.status)).reduce((sum, e) => sum + e.amountCents, 0);
    const paidWorkLogCents = forKey
      .filter(e => e.kind === 'workLog' && isPaid(e.status))
      .reduce((sum, e) => sum + e.amountCents, 0);
    const paidCents = (hasTimedImport ? paidTimedCents : 0) + paidWorkLogCents;

    // The estimate's money is released after its last timer, an import's after its latest report
    const estimateRelease = lastWorkedMs === null ? undefined : releaseAfter(lastWorkedMs, fundsReleaseDays);
    let release: Partial<PayoutRelease> = estimateRelease ?? {};
    if (hasTimedImport) {
      const latestTimed = timed.reduce((latest, e) => (e.createdAt > latest.createdAt ? e : latest));
      release = isValidCreatedAtForWorkDay(latestTimed.createdAt, workDay)
        ? releaseAfter(latestTimed.createdAt, fundsReleaseDays)
        : {};
    }

    cells.push({
      workDay,
      taskId,
      taskName: task?.name ?? ledgerTaskName ?? '',
      actualCents,
      estimatedCents,
      trackedMs,
      importedMinutes,
      statuses: [...new Set(forKey.map(e => e.status).filter(Boolean))],
      releaseDay: release.releaseDay ?? addDays(workDay, fundsReleaseDays),
      releaseTime: release.releaseTime,
      releaseIso: release.releaseIso,
      isEstimate: !hasTimedImport && estimatedCents > 0,
      importedUntilMs,
      estimateRelease: hasTimedImport && estimatedCents > 0 ? estimateRelease : undefined,
      untransferredCents,
      paidCents,
    });
  }

  return cells.sort((a, b) => b.workDay.localeCompare(a.workDay) || a.taskName.localeCompare(b.taskName));
}

/** "$1,234.00 + ~$80.00": imported amounts, then estimates; "—" for none. */
export function formatPayoutAmount(actualCents: number, estimatedCents: number): string {
  const parts = [
    actualCents > 0 && formatCurrency(centsToDollars(actualCents)),
    estimatedCents > 0 && `~${formatCurrency(centsToDollars(estimatedCents))}`,
  ].filter(Boolean) as string[];
  return parts.length > 0 ? parts.join(' + ') : '—';
}

/** A month of reconciliation rows with its totals (Payouts groups by month). */
export interface PayoutMonthGroup {
  /** YYYY-MM */
  month: string;
  cells: PayoutDayCell[];
  trackedMs: number;
  importedMinutes: number;
  actualCents: number;
  estimatedCents: number;
}

/** Cells grouped by their work day's month, newest month first; cell order kept. */
export function groupCellsByMonth(cells: PayoutDayCell[]): PayoutMonthGroup[] {
  const byMonth = new Map<string, PayoutMonthGroup>();
  for (const cell of cells) {
    const month = cell.workDay.slice(0, 7);
    let group = byMonth.get(month);
    if (!group) {
      group = { month, cells: [], trackedMs: 0, importedMinutes: 0, actualCents: 0, estimatedCents: 0 };
      byMonth.set(month, group);
    }
    group.cells.push(cell);
    group.trackedMs += cell.trackedMs;
    group.importedMinutes += cell.importedMinutes;
    group.actualCents += cell.actualCents;
    group.estimatedCents += cell.estimatedCents;
  }
  return [...byMonth.values()].sort((a, b) => b.month.localeCompare(a.month));
}

export interface PayoutSummary {
  /** Imported cents with status 'Untransferred'. */
  availableCents: number;
  /** Imported cents still inside the release window (not Paid, not Untransferred). */
  pendingCents: number;
  /** All estimate cents (tracked time not imported yet), regardless of release day. */
  estimatedCents: number;
  /** Next future day money is released, actuals or estimates. */
  nextReleaseDay: string | null;
  nextReleaseCents: number;
  /** Imported cents with status 'Pending Approval' whose expected release date has passed. */
  overduePendingCents: number;
}

/** Whether a cell's money is released after now (by its exact time when it has one). */
function isFutureRelease(cell: PayoutDayCell, todayStr: string, nowMs: number): boolean {
  return cell.releaseIso ? new Date(cell.releaseIso).getTime() > nowMs : cell.releaseDay > todayStr;
}

/**
 * The Payouts cards: what's available now and overdue (from the cells), and
 * what's pending and released next (from `schedule`, buildReleaseSchedule's
 * rows for the same cells).
 */
export function summarizePayouts(
  cells: PayoutDayCell[],
  todayStr: string,
  schedule: ReleaseScheduleRow[],
  nowMs: number = Date.now()
): PayoutSummary {
  let availableCents = 0;
  let overduePendingCents = 0;
  for (const cell of cells) {
    // Available now: Untransferred only, never Paid or Pending Approval
    availableCents += cell.untransferredCents;
    // Imported money neither available nor paid is pending; past its release, it's overdue
    if (!isFutureRelease(cell, todayStr, nowMs)) {
      overduePendingCents += Math.max(0, cell.actualCents - cell.untransferredCents - cell.paidCents);
    }
  }

  const nextReleaseDay = schedule[0]?.releaseDay ?? null;
  const sum = (rows: ReleaseScheduleRow[], pick: (row: ReleaseScheduleRow) => number) =>
    rows.reduce((total, row) => total + pick(row), 0);
  return {
    availableCents,
    pendingCents: sum(schedule, row => row.actualCents),
    estimatedCents: sum(schedule, row => row.estimatedCents),
    nextReleaseDay,
    nextReleaseCents: sum(
      schedule.filter(row => row.releaseDay === nextReleaseDay),
      row => row.actualCents + row.estimatedCents
    ),
    overduePendingCents,
  };
}

export interface ReleaseScheduleRow {
  releaseDay: string;
  releaseTime?: string;
  releaseIso?: string;
  /** When it's released, to order the rows (local midnight for a row without a time). */
  releaseMs: number;
  actualCents: number;
  estimatedCents: number;
}

/**
 * One amount of money becoming available: an imported entry (at its report
 * time plus the release days) or a day's estimate for tracked time not
 * imported yet (at its last timer's end plus the release days).
 */
export interface ReleaseEvent extends ReleaseScheduleRow {
  taskId: string;
  taskName: string;
  workDay: string;
  /** The site's status, for an imported entry; undefined for an estimate. */
  status?: string;
  /** When the site last reported the entry (its last import), for an imported entry. */
  reportedMs?: number;
}

/** When an imported entry's money is released: its report time plus the release days, else its day's. */
function entryRelease(entry: WorkLogEntry, fundsReleaseDays: number): ReleaseScheduleRow {
  if (isValidCreatedAtForWorkDay(entry.createdAt, entry.workDay)) {
    const release = dayjs(entry.createdAt).add(fundsReleaseDays, 'day');
    return {
      releaseDay: formatDateString(release.toDate()),
      releaseTime: release.local().format('h:mm A'),
      releaseIso: release.toISOString(),
      releaseMs: release.valueOf(),
      actualCents: 0,
      estimatedCents: 0,
    };
  }
  const releaseDay = addDays(entry.workDay, fundsReleaseDays);
  return {
    releaseDay,
    releaseMs: parseDateStringLocal(releaseDay).getTime(),
    actualCents: 0,
    estimatedCents: 0,
  };
}

/**
 * Every release, past and future, soonest first: one per imported entry with
 * money (a deduction's is negative), and one per day's estimate (tracked time
 * not imported yet).
 */
export function buildReleaseEvents(
  cells: PayoutDayCell[],
  entries: WorkLogEntry[],
  fundsReleaseDays: number
): ReleaseEvent[] {
  const events: ReleaseEvent[] = [];
  for (const entry of entries) {
    // A deduction (negative) counts against what's released with it
    if (entry.amountCents === 0) continue;
    const reportedMs = Date.parse(entry.updatedAt);
    events.push({
      ...entryRelease(entry, fundsReleaseDays),
      actualCents: entry.amountCents,
      taskId: entry.taskId,
      taskName: entry.taskName,
      workDay: entry.workDay,
      status: entry.status,
      reportedMs: Number.isNaN(reportedMs) ? undefined : reportedMs,
    });
  }
  // An estimate has tracked time on its day, so its release has an exact
  // time: the cell's, or beside a timed import (whose release the cell's is) its own
  for (const cell of cells) {
    const release = cell.isEstimate ? cell : cell.estimateRelease;
    if (!release) continue;
    events.push({
      releaseDay: release.releaseDay,
      releaseTime: release.releaseTime,
      releaseIso: release.releaseIso,
      releaseMs: Date.parse(String(release.releaseIso)),
      actualCents: 0,
      estimatedCents: cell.estimatedCents,
      taskId: cell.taskId,
      taskName: cell.taskName,
      workDay: cell.workDay,
    });
  }
  return events.sort((a, b) => a.releaseMs - b.releaseMs);
}

/** When the ledger was last refreshed from the site (newest entry update). */
export function lastImportMs(entries: { updatedAt: string }[]): number | null {
  let latest: number | null = null;
  for (const entry of entries) {
    const ms = Date.parse(entry.updatedAt);
    if (!Number.isNaN(ms) && (latest === null || ms > latest)) latest = ms;
  }
  return latest;
}

/** Imported money the site no longer holds back: Paid or Untransferred. */
export function isSettledStatus(status?: string): boolean {
  return isPaid(status) || isUntransferred(status);
}

/**
 * Upcoming releases (strictly after now), soonest first, one row per release
 * minute (at its first release's time): imported money still pending (not Paid, not Untransferred), and the
 * estimates of tracked time not imported yet.
 */
export function buildReleaseSchedule(events: ReleaseEvent[], nowMs: number = Date.now()): ReleaseScheduleRow[] {
  const byKey = new Map<string, ReleaseScheduleRow>();
  for (const event of events) {
    if (event.releaseMs <= nowMs || isSettledStatus(event.status)) continue;
    const { releaseDay, releaseTime, releaseIso, releaseMs } = event;
    // By the minute itself, not its label: the hour the clocks go back comes twice
    const key = releaseTime ? String(Math.floor(releaseMs / 60_000)) : releaseDay;
    const row = byKey.get(key) ?? { releaseDay, releaseTime, releaseIso, releaseMs, actualCents: 0, estimatedCents: 0 };
    byKey.set(key, row);
    row.actualCents += event.actualCents;
    row.estimatedCents += event.estimatedCents;
  }
  return [...byKey.values()].sort((a, b) => a.releaseMs - b.releaseMs);
}

/** Convert ledger cents to the float dollars formatCurrency expects. */
export function centsToDollars(cents: number): number {
  return cents / 100;
}

/** Cents as money ("$1,234.50"). */
export function formatCents(cents: number): string {
  return formatCurrency(centsToDollars(cents));
}

/** Cents as whole dollars, for tight spaces ("$1,235"). */
export function formatWholeCents(cents: number): string {
  return new Intl.NumberFormat(formattingLocale(), {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(Math.round(cents / 100));
}
