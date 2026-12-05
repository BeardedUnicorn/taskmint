/**
 * What the client needs from the shell it runs in (the desktop app today, a
 * browser against a TaskMint server later). The client never imports a
 * shell's APIs: each shell builds a Backend and hands it to startClient.
 *
 * Data commands go through `call`, typed by the backend's own CommandMap
 * (@taskmint/contracts, generated from the Rust), and reject with the
 * backend's reason as a plain string. Events arrive through `subscribe`. Everything that depends on the
 * machine (files, OS notifications, idle time, backup folders) is `platform`.
 * An optional platform feature is absent where it can't work, and the client
 * leaves out what depends on it.
 */

import type { CommandArgs, CommandName, CommandReply, EventName } from '@taskmint/contracts';
import type { DesktopKind } from '../notifications/types';
import type { NotificationPreferences } from '../notifications/preferences';
import type { BackupFileInfo, BackupResult } from '../types/backup';
import type { IdleChoice, IdlePause, InactivitySettings } from '../types/timer';
import type { AppFolder, AppInfo, AppLink, CaptureServerStatus, MenuCommand } from '@taskmint/contracts';

export interface Capabilities {
  /**
   * The shell the client runs in: the desktop app, the same app on a phone or
   * tablet (Android, iOS), or a browser.
   */
  runtime: 'desktop' | 'mobile' | 'web';
  /**
   * Where tracked time lives: on this device (synced with the cloud once
   * signed in), or only in the cloud (the web app, whose page holds a copy).
   */
  dataLocation: 'local' | 'cloud';
}

/**
 * Where a saved file went: a path on disk, a browser download, or a place the
 * system's own picker chose (on a phone), which has no path to show.
 */
export type SavedFile = { kind: 'path'; path: string } | { kind: 'download'; name: string } | { kind: 'picked' };

export interface FilePlatform {
  /** Asks where to save `contents` and saves it there. Null when the user cancels. */
  save(file: { contents: string; suggestedName: string; format: 'json' | 'csv' }): Promise<SavedFile | null>;
  /** Asks for a JSON file and reads it. Null when the user cancels. */
  openJson(): Promise<string | null>;
}

/** An OS notification for the system to show later. */
export interface LaterNotification {
  /** Setting another with the same id replaces it. */
  id: number;
  atMs: number;
  kind: DesktopKind;
  title: string;
  body: string;
}

/** One phase of the withdrawal notice: what it says. */
export interface WithdrawalNoticeText {
  title: string;
  body: string;
}

/**
 * The phone's persistent notification about the next scheduled withdrawal.
 * The system shows it from showFromMs, counting down to dueMs (`upcoming`),
 * then from dueMs as `ready`, until it's set again or taken back.
 */
export interface WithdrawalNotice {
  showFromMs: number;
  dueMs: number;
  upcoming: WithdrawalNoticeText;
  ready: WithdrawalNoticeText;
}

export interface NotificationPlatform {
  /** Shows an OS notification; resolves to whether one was shown. */
  show(kind: DesktopKind, title: string, body: string): Promise<boolean>;
  /**
   * Sets a notification for the system to show at its time, even with the
   * app closed (a phone's alarm). Resolves to whether it was set: not when
   * the preferences turn it off or the time has passed. Absent where the
   * app has to be running to notify (a desktop, a browser).
   */
  schedule?(notification: LaterNotification): Promise<boolean>;
  /** Takes back the notification set with `id`; present along with `schedule`. */
  cancel?(id: number): Promise<void>;
  /**
   * Sets the persistent notification about the next scheduled withdrawal, in
   * place of any before it, or takes it back (null). Absent where the system
   * can't keep a notification up with the app closed (a desktop, a browser).
   */
  setWithdrawalNotice?(notice: WithdrawalNotice | null): Promise<void>;
  /** The preferences for notifications the shell raises itself (the long-run reminder, idle pauses). */
  setPreferences?(preferences: NotificationPreferences): Promise<void>;
  /**
   * Asks the user to let the app notify (Android 13 and later), unless they
   * already answered. Absent where the system doesn't need asking first.
   */
  askPermission?(): void;
  /**
   * What the notification the user last tapped opens (a page, a dialog), or
   * null, once. The app asks when it starts (a tap can start it) and on each
   * `notification-opened` event. Absent where a tap can't say (a browser).
   */
  takeOpened?(): Promise<MenuCommand | null>;
}

/** System idle time: pausing a timer while you're away, and the long-run reminder. */
export interface IdlePlatform {
  /** Whether this OS reports idle time. */
  isSupported(): Promise<boolean>;
  setSettings(settings: InactivitySettings): Promise<void>;
  /** The "you were away" question raised before the client was listening. */
  getPending(): Promise<IdlePause | null>;
  resolve(choice: IdleChoice): Promise<void>;
}

/** Automatic backups into a folder on this computer. */
export interface FolderBackupPlatform {
  /** Where backups go until the user picks a folder; null when the platform has none. */
  defaultFolder(): Promise<string | null>;
  /** Asks for a folder. Null when the user cancels. */
  pickFolder(): Promise<string | null>;
  validateFolder(path: string): Promise<{ isValid: boolean; error?: string }>;
  /** Writes a backup and keeps the newest `maxBackups`. */
  write(backup: { folder: string; contents: string; maxBackups: number }): Promise<BackupResult>;
  /** The backups in `folder`, newest first, each checked to read as an export (none when it isn't there). */
  list(folder: string): Promise<BackupFileInfo[]>;
  /** One of them, by the name `list` gave, to restore from. */
  read(folder: string, name: string): Promise<string>;
}

/** A row of the tray's menu: its title and the smaller line under it. */
export interface TrayLine {
  title: string;
  detail: string;
}

/**
 * Today's and this week's figures for the tray: the widgets'
 * (`WidgetSnapshot['today']`), with their day, and the live timer's session's
 * (`timer.session`, with the timer's day; null with no live timer). Past the
 * timer's day the title beside the icon shows the session's.
 */
export type TrayToday = WidgetSnapshot['today'] &
  Pick<WidgetSnapshot, 'day'> & { session: (WidgetCount & { day: string }) | null };

/** The system tray: the menu bar's item and its menu (desktop). */
export interface TrayPlatform {
  /** Today's and this week's figures: the title beside the icon and the menu's rows. The tray counts a running timer's up itself. */
  setToday(today: TrayToday): Promise<void>;
  /** The menu's row about the next withdrawal; null removes it. */
  setWithdrawal(line: TrayLine | null): Promise<void>;
}

/**
 * A phone's status bar, which the app draws under (Android). It follows the
 * app's own light or dark theme, not the system's.
 */
export interface SystemBarsPlatform {
  /** Draws the clock and icons to read on this theme. */
  setTheme(theme: 'light' | 'dark'): void;
  /**
   * How much of the screen's bottom (CSS px) the navigation bar or gesture
   * area covers. The app draws under it too, and the webview doesn't report
   * it to CSS (env(safe-area-inset-bottom) is 0).
   */
  bottomInset(): number;
  /**
   * How much of the screen's bottom (CSS px) the on-screen keyboard covers,
   * 0 while it's down. Older webviews don't shrink the visual viewport for
   * it.
   */
  keyboardInset(): number;
  /** Calls `listener` when either inset changes. Returns a function that stops it. */
  onInsetsChange(listener: () => void): () => void;
}

/**
 * A phone's launch screen (Android), which stays over the app until the app
 * has drawn, so a cold start shows TaskMint instead of a blank page.
 */
export interface SplashScreenPlatform {
  /** The app is on screen: the launch screen fades out. Later calls do nothing. */
  hide(): void;
}

/**
 * A phone's back gesture and button (Android). Left to itself, Android's
 * back leaves the app from any page, even with a dialog open; the app takes
 * it over to close what's open and step back first.
 */
export interface BackButtonPlatform {
  /** Calls `handler` on each press, in place of Android's own back. Resolves to a function that stops it. */
  listen(handler: () => void): Promise<() => void>;
  /** Sends the app to the background, as back does from an app's first screen. */
  leaveApp(): void;
}

/**
 * A launcher shortcut (Android: long-press the app's icon). It opens the app
 * for `action` (LAUNCH_ACTIONS).
 */
export interface AppShortcut {
  /** Stays the same for the same shortcut, so the launcher keeps a pinned one. */
  id: string;
  /** Short, for where there's little room. */
  label: string;
  longLabel: string;
  icon: 'task' | 'addTime' | 'payouts';
  action: string;
}

/** The launcher's shortcuts to the app (Android). */
export interface AppShortcutsPlatform {
  /** In the order shown, the first nearest the icon. Replaces those set before. */
  set(shortcuts: AppShortcut[]): void;
}

/**
 * What the home-screen widgets show (Android), as the app works it out:
 * text ready to show, and the times the widgets count from or check. Each
 * widget reads its own part (Today: `today` and `timer`; Payouts; the
 * Calendar's `agenda`; the This week chart's `week`).
 */
/**
 * Time and money as the phone shows them: standing still, or growing with a
 * running timer, which the phone (and the menu bar) count up on their own.
 */
export interface WidgetCount {
  /** "~$45": an estimate is marked. */
  money: string;
  time: string;
  /**
   * While they count: when the time would have started had it never stopped
   * (the phone's widget and timer notification count from it). Null while the
   * time stands still.
   */
  countingFromMs: number | null;
  /** The time while it stands still; null while it counts. */
  timeMs: number | null;
  /**
   * While a running timer grows the money: it's `baseCents + perHourCents ×
   * (now − fromMs) / an hour`, so the phone keeps it up with TaskMint closed.
   * Null while the money stands still (`money` is it).
   */
  earning: { baseCents: number; perHourCents: number; fromMs: number } | null;
  /**
   * The money in cents while it stands still; null while it grows (`earning`
   * has it then). With it, a phone whose own button starts or resumes a timer
   * works out `earning` itself.
   */
  moneyCents: number | null;
}

export interface WidgetSnapshot {
  /** The widgets read only this version: an older snapshot shows "Open TaskMint…" until a new one comes. */
  version: 2;
  updatedAtMs: number;
  /** The local day (YYYY-MM-DD) the figures are for: once it's past, Today says "Yesterday" or the date. */
  day: string;
  /** Today's time and money (they count while a timer begun today runs). */
  today: WidgetCount & {
    goalPercent: number | null;
    /**
     * This week's money and time, as Home has them (a tall widget shows
     * them), and its progress toward the weekly goal in whole percents (null:
     * no weekly goal, or an older TaskMint's snapshot without it).
     */
    week: { money: string; time: string; goalPercent: number | null };
  };
  /** The live timer; null when nothing runs or waits paused. */
  timer: {
    task: string;
    /** While it runs: when it would have started had it never paused. Null while paused. */
    countingFromMs: number | null;
    /**
     * What today's money grows by an hour while this timer's task runs; null
     * when it doesn't grow with it (no rate, or the day's money is the
     * site's). For a phone's own Resume button.
     */
    perHourCents: number | null;
    /**
     * The local day (YYYY-MM-DD) the timer's time belongs to: the day it
     * began. Once that isn't the reader's today (the timer ran past
     * midnight), the phone and the menu bar show `session` instead of today.
     */
    day: string;
    /**
     * The timer's session's time and money, as Home's "This session" has
     * them (counting while the timer runs). `perHourCents` is what they grow
     * by an hour while it runs, at its rate; null with no rate. (An older
     * TaskMint's snapshot has neither this nor `day`.)
     */
    session: WidgetCount & { perHourCents: number | null };
  } | null;
  /**
   * The task a phone's Start button begins: the one used most recently, of
   * those not archived; null before any task has been used. `perHourCents`
   * as the timer's.
   */
  start: { taskId: string; task: string; perHourCents: number | null } | null;
  /** The next withdrawal, else the next release; null when neither is on the way. */
  payouts: WidgetPayouts | null;
  agenda: WidgetAgenda;
  week: WidgetWeek;
}

export interface WidgetPayouts {
  /** "Next withdrawal", or "Next release" until a withdrawal is recorded. */
  label: string;
  amount: string;
  /** "Opens Mon, Nov 10, 6:25 PM", "Ready to withdraw", or the release's day. */
  status: string;
  isOpen: boolean;
  /** When the next withdrawal opens: the widget says "Ready to withdraw" from then. */
  opensAtMs: number | null;
  /** "Next release Fri, Nov 14 · $230", under a withdrawal. */
  nextRelease: string | null;
  /** What to do for more, when there's no withdrawal to plan from. */
  hint: string | null;
  /**
   * The next few release days, soonest first: a tall widget lists them. The
   * phone drops each of a day's `parts` as its time passes (and the day with
   * its last), adding up what's left. A `held` day is released before the
   * next withdrawal opens: its money is in `amount` already.
   */
  releases: { day: string; amount: string; held: boolean; parts: WidgetMoneyStep[] }[];
  /**
   * How the next withdrawal grows after it opens (null with no withdrawal to
   * plan from): `amount` in cents, and each later release it would take. The
   * phone adds the steps whose time has passed.
   */
  growth: { cents: number; estimated: boolean; steps: WidgetMoneyStep[] } | null;
}

/**
 * Money released at a time: the end of its release minute (as Payouts rows
 * are). Its cents are what the phone adds to its running total (what's left
 * of a day, what a withdrawal has grown to), which is in whole dollars
 * wherever an estimate is among the amounts (widgets/payoutsWidget).
 */
export interface WidgetMoneyStep {
  atMs: number;
  cents: number;
  estimated: boolean;
}

/** A day's badge in the Calendar: money released (or still to be), a withdrawal, the next withdrawal's opening. */
export type WidgetBadgeKind = 'release' | 'releaseAhead' | 'withdrawal' | 'opens' | 'openNow';

/** Where a day sits in its week's card: its corners round at the card's top and bottom. */
export type WidgetRowPosition = 'top' | 'middle' | 'bottom' | 'single';

export type WidgetAgendaRow =
  | {
      kind: 'week';
      /** The week's first day (YYYY-MM-DD). */
      date: string;
      /** "Week of Nov 8" */
      title: string;
      /** "20h 22m · ~$402", or null for a week with no work. */
      totals: string | null;
    }
  | {
      kind: 'day';
      date: string;
      /** "Fri" */
      weekday: string;
      dayOfMonth: string;
      isToday: boolean;
      time: string | null;
      goalPercent: number | null;
      money: string | null;
      badges: { kind: WidgetBadgeKind; text: string }[];
      position: WidgetRowPosition;
      /** The day in words, for screen readers. */
      spoken: string;
    };

/** The Calendar widget's list: the phone's Calendar agenda, from recent weeks to the upcoming releases. */
export interface WidgetAgenda {
  /** "November" */
  month: string;
  /** This month's money so far, or null for none. */
  monthMoney: string | null;
  rows: WidgetAgendaRow[];
  /** This week's header row: the list opens there. */
  thisWeekIndex: number;
}

/** The This week chart: a bar a day, Sunday to Saturday. */
export interface WidgetWeek {
  /** "~$402 · 14h 5m" */
  totals: string;
  /** What the bars measure: money, or time when the week has no money (no rates). */
  measure: 'money' | 'time';
  /** Where the daily goal's line is (0–10000 of the chart's height), or null for none. */
  goalLevel: number | null;
  /** This week's progress toward the weekly goal in whole percents, or null for none (as today.week.goalPercent). */
  goalPercent: number | null;
  days: {
    /** "S" */
    letter: string;
    /** The bar's height, 0–10000 of the chart's. */
    level: number;
    /** "$65", "2h 10m", or "" for nothing. */
    amount: string;
    isToday: boolean;
    isFuture: boolean;
    spoken: string;
  }[];
}

/** The home-screen widgets (Android): they show the latest snapshot sent. */
export interface WidgetsPlatform {
  update(snapshot: WidgetSnapshot): void;
}

/** What the phone needs to read the account's published widgets with TaskMint closed. */
export interface BackgroundSyncLink {
  uid: string;
  /** The epoch this device is linked to: figures published under another aren't its. */
  epoch: number;
  /** This device's: what it published itself it has already. */
  deviceId: string;
  /** The signed-in user's Firebase refresh token: the phone trades it for ID tokens. */
  refreshToken: string;
  /** The Firebase web app's key and project (CloudConfig). */
  apiKey: string;
  projectId: string;
  /** Development builds: the Auth and Firestore emulators on this host. */
  emulatorHost?: string;
}

/**
 * Sync with the app closed (Android): the phone reads the widgets' figures
 * the account's other devices publish (docs/contracts/widgets.md) and shows
 * them, and the running timer's notification with them.
 */
export interface BackgroundSyncPlatform {
  /** This device syncs with an account: read its published figures from now on. */
  set(link: BackgroundSyncLink): void;
  /** It no longer does: stop, and forget the token. */
  clear(): void;
  /** Whether the timer's notification is wanted (Settings → Notifications, this device's). */
  setTimerNotice(wanted: boolean): void;
}

/** Touch feedback as the timer starts or resumes, pauses, or stops. */
export type HapticKind = 'start' | 'pause' | 'stop';

/** A band of the screen, in CSS px. */
export interface ScreenArea {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where a swipe in from the screen's left edge opens the menu (Android): the
 * system's back gesture leaves that band to the app.
 */
export interface EdgeSwipePlatform {
  /** The band, or null for none. */
  setArea(area: ScreenArea | null): void;
}

/** How far an update's download is, in bytes; `total` is null when the server doesn't say. */
export interface AppUpdateProgress {
  downloaded: number;
  total: number | null;
}

/**
 * The app's own update where the system installs it (Android): the app
 * downloads the release and opens the system's installer on it.
 */
export interface AppUpdatePlatform {
  /** Resolves once the installer is open; rejects with why it couldn't be. */
  download(version: string, onProgress: (progress: AppUpdateProgress) => void): Promise<void>;
}

/** Usage analytics (Firebase Analytics): the web app's, and Android's native SDK. */
export interface AnalyticsPlatform {
  /** On or off, as Settings → Privacy says. */
  setEnabled(enabled: boolean): void;
  /** A page the app showed. */
  screen(name: string): void;
}

export interface Platform {
  files: FilePlatform;
  notifications: NotificationPlatform;
  idle?: IdlePlatform;
  folderBackups?: FolderBackupPlatform;
  tray?: TrayPlatform;
  systemBars?: SystemBarsPlatform;
  splashScreen?: SplashScreenPlatform;
  backButton?: BackButtonPlatform;
  appShortcuts?: AppShortcutsPlatform;
  widgets?: WidgetsPlatform;
  backgroundSync?: BackgroundSyncPlatform;
  /** A short buzz (Android), as the phone's touch feedback setting allows. */
  haptics?(kind: HapticKind): void;
  edgeSwipe?: EdgeSwipePlatform;
  appUpdate?: AppUpdatePlatform;
  /** Shows a file the app just wrote in the file manager. */
  reveal?(path: string): Promise<void>;
  /** The localhost server the browser extension delivers captures to. */
  captureStatus?(): Promise<CaptureServerStatus>;
  /**
   * Google sign-in for cloud sync, the shell's own way (the desktop's
   * system browser, Android's account picker): the Google ID token. Absent
   * where the browser's popup does it, or the build has no client for it.
   * `theme` is the app's: the desktop's browser comes back to a page in it.
   */
  googleSignIn?(theme: 'light' | 'dark'): Promise<string>;
  analytics?: AnalyticsPlatform;
  /** What this copy of TaskMint is and where its files are (About). Absent in a browser. */
  appInfo?(): Promise<AppInfo>;
  /** Opens one of TaskMint's pages (its repository, help, a new issue, the releases) in the browser. */
  openLink?(link: AppLink): Promise<void>;
  /** Shows the data or logs folder in the file manager (desktop). */
  openFolder?(folder: AppFolder): Promise<void>;
}

/** A command's arguments, left out for a command that takes none. */
export type CommandArgsParam<K extends CommandName> = CommandArgs<K> extends void ? [] : [args: CommandArgs<K>];

export interface Backend {
  readonly capabilities: Capabilities;
  call<K extends CommandName>(command: K, ...args: CommandArgsParam<K>): Promise<CommandReply<K>>;
  /** Calls `handler` with each payload of `event` until the returned function is called. */
  subscribe<T = unknown>(event: EventName, handler: (payload: T) => void): () => void;
  readonly platform: Platform;
}
