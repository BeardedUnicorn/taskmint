import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import { onBackButtonPress } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { listen, type Event } from '@tauri-apps/api/event';
import { CORE_ERRORS } from '@taskmint/contracts';
import type { TrayToday } from '@taskmint/client/backend';
import { createTauriBackend } from '../tauriBackend';

const { EXPORT_CANCELLED, IMPORT_CANCELLED } = CORE_ERRORS;

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/api/app', () => ({ onBackButtonPress: vi.fn() }));

const mockInvoke = vi.mocked(invoke);
const mockListen = vi.mocked(listen);
const backend = createTauriBackend({ runtime: 'desktop', dataLocation: 'local' });
const { platform } = backend;

/** The commands dispatch was asked to run, with their args. */
function dispatched() {
  return mockInvoke.mock.calls.map(([name, payload]) => {
    expect(name).toBe('dispatch');
    const { command, args } = payload as { command: string; args: Record<string, unknown> };
    return Object.keys(args).length === 0 ? [command] : [command, args];
  });
}

describe('createTauriBackend', () => {
  beforeEach(() => {
    mockInvoke.mockResolvedValue('result');
  });

  it('is the desktop the Rust side reported', () => {
    expect(backend.capabilities).toEqual({ runtime: 'desktop', dataLocation: 'local' });
    expect(createTauriBackend({ runtime: 'desktop', dataLocation: 'cloud' }).capabilities.dataLocation).toBe('cloud');
  });

  it('runs data commands by name through dispatch', async () => {
    await expect(backend.call('start_task', { taskId: 't1', taskName: 'Annotation' })).resolves.toBe('result');
    await backend.call('get_sessions');
    expect(mockInvoke).toHaveBeenCalledWith('dispatch', {
      command: 'start_task',
      args: { taskId: 't1', taskName: 'Annotation' },
    });
    expect(dispatched()).toEqual([['start_task', { taskId: 't1', taskName: 'Annotation' }], ['get_sessions']]);
  });

  it("rejects with the command's reason", async () => {
    mockInvoke.mockRejectedValue('inactive session');
    await expect(backend.call('start_timer_instance', { instanceId: 'i1' })).rejects.toBe('inactive session');
  });

  describe('subscribe', () => {
    it("hands over each event's payload until unsubscribed", async () => {
      const stop = vi.fn();
      let deliver: (event: Event<unknown>) => void = () => {};
      mockListen.mockImplementation(async (_event, handler) => {
        deliver = handler as typeof deliver;
        return stop;
      });
      const handler = vi.fn();

      const unsubscribe = backend.subscribe('sessions-changed', handler);
      await vi.waitFor(() => expect(mockListen).toHaveBeenCalledWith('sessions-changed', expect.any(Function)));
      deliver({ event: 'sessions-changed', id: 1, payload: { reason: 'rename' } });
      await Promise.resolve();
      unsubscribe();

      expect(handler).toHaveBeenCalledWith({ reason: 'rename' });
      expect(stop).toHaveBeenCalledTimes(1);
    });

    it('removes a listener that registers after unsubscribing', async () => {
      const stop = vi.fn();
      let registered: (stop: () => void) => void = () => {};
      mockListen.mockReturnValue(new Promise(resolve => (registered = resolve)));

      const unsubscribe = backend.subscribe('idle-returned', vi.fn());
      unsubscribe();
      registered(stop);

      await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    });

    it('logs a listener Tauri refused', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockListen.mockRejectedValue('no event plugin');

      backend.subscribe('idle-returned', vi.fn())();

      await vi.waitFor(() =>
        expect(error).toHaveBeenCalledWith('Failed to listen for idle-returned:', 'no event plugin')
      );
      error.mockRestore();
    });
  });

  describe('files', () => {
    it('saves a CSV through the Save dialog', async () => {
      mockInvoke.mockResolvedValue('/Users/me/entries.csv');

      await expect(
        platform.files.save({ contents: 'a,b', suggestedName: 'entries.csv', format: 'csv' })
      ).resolves.toEqual({
        kind: 'path',
        path: '/Users/me/entries.csv',
      });
      expect(dispatched()).toEqual([['export_csv_file', { csv: 'a,b', suggestedFilename: 'entries.csv' }]]);
    });

    it('saves a JSON export through the Save dialog', async () => {
      mockInvoke.mockResolvedValue('/Users/me/export.json');

      await expect(
        platform.files.save({ contents: '{}', suggestedName: 'export.json', format: 'json' })
      ).resolves.toEqual({
        kind: 'path',
        path: '/Users/me/export.json',
      });
      expect(dispatched()).toEqual([['export_data_to_file', { dataJson: '{}', suggestedFilename: 'export.json' }]]);
    });

    it("has no path for a document Android's picker chose", async () => {
      mockInvoke.mockResolvedValue(null);

      await expect(
        platform.files.save({ contents: '{}', suggestedName: 'export.json', format: 'json' })
      ).resolves.toEqual({ kind: 'picked' });
    });

    it('is null when the Save dialog is dismissed, and rejects on a real failure', async () => {
      mockInvoke.mockRejectedValueOnce(EXPORT_CANCELLED);
      await expect(platform.files.save({ contents: 'a', suggestedName: 'a.csv', format: 'csv' })).resolves.toBeNull();

      mockInvoke.mockRejectedValueOnce('Failed to write export file: disk full');
      await expect(platform.files.save({ contents: 'a', suggestedName: 'a.csv', format: 'csv' })).rejects.toBe(
        'Failed to write export file: disk full'
      );
    });

    it('opens a JSON file, null when the Open dialog is dismissed', async () => {
      mockInvoke.mockResolvedValueOnce('{"version":"2"}');
      await expect(platform.files.openJson()).resolves.toBe('{"version":"2"}');
      expect(dispatched()).toEqual([['import_data_from_file']]);

      mockInvoke.mockRejectedValueOnce(IMPORT_CANCELLED);
      await expect(platform.files.openJson()).resolves.toBeNull();
    });
  });

  it('shows OS notifications and applies their preferences in Rust', async () => {
    mockInvoke.mockResolvedValue(true);
    await expect(platform.notifications.show('longRun', 'Still working?', '4h')).resolves.toBe(true);
    const prefs = { enabled: true } as never;
    await platform.notifications.setPreferences!(prefs);

    expect(dispatched()).toEqual([
      ['show_desktop_notification', { kind: 'longRun', title: 'Still working?', body: '4h' }],
      ['set_notification_preferences', { prefs }],
    ]);
    // A desktop notifies while it runs, so it sets none for later
    expect(platform.notifications.schedule).toBeUndefined();
    expect(platform.notifications.cancel).toBeUndefined();
  });

  it('takes what a tapped notification opens from Rust', async () => {
    mockInvoke.mockResolvedValueOnce({ type: 'showView', view: 'payouts' });
    await expect(platform.notifications.takeOpened!()).resolves.toEqual({ type: 'showView', view: 'payouts' });
    expect(dispatched()).toEqual([['take_opened_notification']]);
  });

  it('reaches the idle monitor', async () => {
    const idle = platform.idle!;
    await idle.isSupported();
    await idle.setSettings({ enabled: true, thresholdMinutes: 10, longRunHours: 4 });
    await idle.getPending();
    await idle.resolve('keepResume');

    expect(dispatched()).toEqual([
      ['get_idle_support'],
      ['set_idle_settings', { settings: { enabled: true, thresholdMinutes: 10, longRunHours: 4 } }],
      ['get_idle_pause'],
      ['resolve_idle_pause', { choice: 'keepResume' }],
    ]);
  });

  describe('folder backups', () => {
    const folders = platform.folderBackups!;

    it('default to a folder Rust names, and pick one with its folder dialog', async () => {
      mockInvoke.mockResolvedValueOnce('/Users/me/Library/Application Support/com.taskmint.desktop/Backups');
      await expect(folders.defaultFolder()).resolves.toBe(
        '/Users/me/Library/Application Support/com.taskmint.desktop/Backups'
      );
      mockInvoke.mockResolvedValueOnce(null);
      await expect(folders.pickFolder()).resolves.toBeNull();

      expect(dispatched()).toEqual([['default_backup_dir'], ['pick_backup_dir']]);
    });

    it('validate and write through Rust', async () => {
      await folders.validateFolder('/Users/me/Backups');
      await folders.write({ folder: '/Users/me/Backups', contents: '{}', maxBackups: 10 });

      expect(dispatched()).toEqual([
        ['validate_backup_path', { path: '/Users/me/Backups' }],
        ['perform_automatic_backup', { backupPath: '/Users/me/Backups', currentDataJson: '{}', maxBackups: 10 }],
      ]);
    });

    it('list the backups in the folder and read one through Rust', async () => {
      await folders.list('/Users/me/Backups');
      await folders.read('/Users/me/Backups', 'time_tracker_backup_20261101_120000.json');

      expect(dispatched()).toEqual([
        ['list_backups', { folder: '/Users/me/Backups' }],
        ['read_backup', { folder: '/Users/me/Backups', name: 'time_tracker_backup_20261101_120000.json' }],
      ]);
    });
  });

  it('sends the tray its figures and its withdrawal row', async () => {
    const line = { title: 'Withdrawal Open', detail: '$10.00 available' };
    const today = { day: '2026-11-10', money: '$45' } as unknown as TrayToday;
    await platform.tray!.setToday(today);
    await platform.tray!.setWithdrawal(line);
    await platform.tray!.setWithdrawal(null);

    expect(dispatched()).toEqual([
      ['set_tray_today', { today }],
      ['set_tray_withdrawal', { withdrawal: line }],
      ['set_tray_withdrawal', { withdrawal: null }],
    ]);
  });

  it('reveals files and reports the capture server', async () => {
    await platform.reveal!('/Users/me/export.json');
    await platform.captureStatus!();

    expect(dispatched()).toEqual([['reveal_path', { path: '/Users/me/export.json' }], ['get_capture_server_status']]);
  });

  it("tells About what this copy is, and opens TaskMint's pages and folders", async () => {
    await platform.appInfo!();
    await platform.openLink!('issues');
    await platform.openFolder!('logs');

    expect(dispatched()).toEqual([
      ['get_app_info'],
      ['open_link', { link: 'issues' }],
      ['open_folder', { folder: 'logs' }],
    ]);
  });

  it("on a phone or tablet, has only files, notifications and About's facts and links", async () => {
    const mobile = createTauriBackend({ runtime: 'mobile', dataLocation: 'local' });
    expect(mobile.capabilities.runtime).toBe('mobile');
    expect(Object.keys(mobile.platform).sort()).toEqual(['appInfo', 'files', 'notifications', 'openLink']);
    expect(mobile.platform.files).toBe(platform.files);
    expect(mobile.platform.notifications.show).toBe(platform.notifications.show);

    await mobile.platform.files.openJson();
    expect(dispatched()).toEqual([['import_data_from_file']]);
  });

  it('on a phone or tablet, sets notifications for later, takes them back, and asks to notify', async () => {
    const { notifications } = createTauriBackend({ runtime: 'mobile', dataLocation: 'local' }).platform;
    mockInvoke.mockResolvedValue(true);
    const atMs = Date.UTC(2026, 10, 12, 18, 25);
    await expect(
      notifications.schedule!({ id: 4100, atMs, kind: 'withdrawalReady', title: 'Withdrawal ready', body: '$80.00' })
    ).resolves.toBe(true);
    await notifications.cancel!(4100);
    const notice = {
      showFromMs: atMs - 3_600_000,
      dueMs: atMs,
      upcoming: { title: 'Next withdrawal', body: 'Thu, Nov 12, 6:25 PM · $80.00' },
      ready: { title: 'Withdrawal ready', body: '$80.00 is ready to withdraw.' },
    };
    await notifications.setWithdrawalNotice!(notice);
    await notifications.setWithdrawalNotice!(null);
    notifications.askPermission!();

    expect(dispatched()).toEqual([
      [
        'schedule_notification',
        {
          id: 4100,
          at: '2026-11-12T18:25:00.000Z',
          kind: 'withdrawalReady',
          title: 'Withdrawal ready',
          body: '$80.00',
        },
      ],
      ['cancel_notification', { id: 4100 }],
      ['set_withdrawal_notice', { notice }],
      ['set_withdrawal_notice', { notice: null }],
      ['ask_to_notify'],
    ]);
    // A desktop has nothing to ask, nor a notice to keep up
    expect(platform.notifications.askPermission).toBeUndefined();
    expect(platform.notifications.setWithdrawalNotice).toBeUndefined();
  });

  it('on Android, hands Rust what MainActivity says opened the app, before taking what it opens', async () => {
    const taps: Array<string | null> = [JSON.stringify({ notification: 4100, action: 'tap' })];
    vi.stubGlobal('TaskMintApp', { moveToBack: vi.fn(), takeLaunch: () => taps.shift() ?? null });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const { notifications } = createTauriBackend({ runtime: 'mobile', dataLocation: 'local' }).platform;

    // The tap that started the app
    mockInvoke.mockResolvedValueOnce(null).mockResolvedValueOnce({ type: 'showView', view: 'payouts' });
    await expect(notifications.takeOpened!()).resolves.toEqual({ type: 'showView', view: 'payouts' });
    // A notification's button while the app runs: MainActivity says so, and
    // Rust hears of it at once; then a widget's button, the same way
    taps.push(JSON.stringify({ notification: 4200, action: 'pause' }));
    window.__taskmintLaunched!();
    await vi.waitFor(() => expect(dispatched()).toHaveLength(3));
    taps.push(JSON.stringify({ action: 'resume' }));
    window.__taskmintLaunched!();
    await vi.waitFor(() => expect(dispatched()).toHaveLength(4));
    // None left: only what a tap opens is asked
    await notifications.takeOpened!();

    expect(dispatched()).toEqual([
      ['notification_action', { id: 4100, action: 'tap' }],
      ['take_opened_notification'],
      ['notification_action', { id: 4200, action: 'pause' }],
      ['launch_action', { action: 'resume' }],
      ['take_opened_notification'],
    ]);
  });

  it('on Android without the bridge, only takes what a tap opens', async () => {
    const { notifications } = createTauriBackend({ runtime: 'mobile', dataLocation: 'local' }).platform;
    await notifications.takeOpened!();
    expect(dispatched()).toEqual([['take_opened_notification']]);
  });

  it('on Android, sets the status bar and reads the bottom inset through the bridge MainActivity adds', () => {
    const setTheme = vi.fn();
    vi.stubGlobal('TaskMintSystemBars', { setTheme, bottomInset: () => 24, keyboardInset: () => 320 });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    const android = createTauriBackend({ runtime: 'mobile', dataLocation: 'local' });
    android.platform.systemBars!.setTheme('light');
    android.platform.systemBars!.setTheme('dark');

    expect(Object.keys(android.platform).sort()).toEqual([
      'appInfo',
      'files',
      'notifications',
      'openLink',
      'systemBars',
    ]);
    expect(setTheme.mock.calls).toEqual([['light'], ['dark']]);
    expect(android.platform.systemBars!.bottomInset()).toBe(24);
    expect(android.platform.systemBars!.keyboardInset()).toBe(320);

    // MainActivity calls window.__taskmintInsets on each change
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = android.platform.systemBars!.onInsetsChange(first);
    android.platform.systemBars!.onInsetsChange(second);
    window.__taskmintInsets!();
    stopFirst();
    window.__taskmintInsets!();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    expect(dispatched()).toEqual([]);
    // The desktop has no status bar, bridge or not
    expect(createTauriBackend({ runtime: 'desktop', dataLocation: 'local' }).platform.systemBars).toBeUndefined();
  });

  it("takes Android's launch screen down through the bridge MainActivity adds", () => {
    const hide = vi.fn();
    vi.stubGlobal('TaskMintSplash', { hide });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    const android = createTauriBackend({ runtime: 'mobile', dataLocation: 'local' });
    android.platform.splashScreen!.hide();

    expect(Object.keys(android.platform).sort()).toEqual([
      'appInfo',
      'files',
      'notifications',
      'openLink',
      'splashScreen',
    ]);
    expect(hide).toHaveBeenCalledTimes(1);
    expect(dispatched()).toEqual([]);
    // The desktop has no launch screen, bridge or not
    expect(createTauriBackend({ runtime: 'desktop', dataLocation: 'local' }).platform.splashScreen).toBeUndefined();
  });

  it("takes over Android's back through Tauri's app plugin, and leaves the app through MainActivity", async () => {
    const moveToBack = vi.fn();
    vi.stubGlobal('TaskMintApp', { moveToBack });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const unregister = vi.fn(async () => undefined);
    vi.mocked(onBackButtonPress).mockResolvedValue({ unregister } as unknown as Awaited<
      ReturnType<typeof onBackButtonPress>
    >);

    const android = createTauriBackend({ runtime: 'mobile', dataLocation: 'local' });
    const handler = vi.fn();
    const stop = await android.platform.backButton!.listen(handler);
    vi.mocked(onBackButtonPress).mock.calls[0][0]({ canGoBack: false });
    expect(handler).toHaveBeenCalledTimes(1);
    stop();
    expect(unregister).toHaveBeenCalled();

    android.platform.backButton!.leaveApp();
    expect(moveToBack).toHaveBeenCalledTimes(1);
    expect(Object.keys(android.platform).sort()).toEqual([
      'appInfo',
      'appShortcuts',
      'appUpdate',
      'backButton',
      'backgroundSync',
      'edgeSwipe',
      'files',
      'haptics',
      'notifications',
      'openLink',
      'widgets',
    ]);
    expect(dispatched()).toEqual([]);
    // The desktop has no back button, bridge or not
    expect(createTauriBackend({ runtime: 'desktop', dataLocation: 'local' }).platform.backButton).toBeUndefined();
  });

  it("sets shortcuts, widgets, touch feedback and the swipe band, and updates, through MainActivity's app bridge", async () => {
    const bridge = {
      moveToBack: vi.fn(),
      takeLaunch: vi.fn(),
      setShortcuts: vi.fn(),
      updateWidgets: vi.fn(),
      setBackgroundSync: vi.fn(),
      clearBackgroundSync: vi.fn(),
      setBackgroundTimerNotice: vi.fn(),
      haptic: vi.fn(),
      setEdgeSwipeArea: vi.fn(),
      downloadUpdate: vi.fn(),
    };
    vi.stubGlobal('TaskMintApp', bridge);
    onTestFinished(() => {
      vi.unstubAllGlobals();
      delete window.__taskmintUpdate;
    });
    const { platform: android } = createTauriBackend({ runtime: 'mobile', dataLocation: 'local' });

    const shortcut = {
      id: 'payouts',
      label: 'Payouts',
      longLabel: 'Payouts',
      icon: 'payouts',
      action: 'payouts',
    } as const;
    android.appShortcuts!.set([shortcut]);
    expect(bridge.setShortcuts).toHaveBeenCalledWith(JSON.stringify([shortcut]));
    const snapshot = {
      version: 2 as const,
      updatedAtMs: 1,
      day: '2026-11-13',
      today: {
        money: '$0',
        time: '0m',
        countingFromMs: null,
        timeMs: 0,
        earning: null,
        moneyCents: 0,
        goalPercent: null,
        week: { money: '$0', time: '0m', goalPercent: null },
      },
      timer: null,
      start: null,
      payouts: null,
      agenda: { month: 'November', monthMoney: null, rows: [], thisWeekIndex: 0 },
      week: { totals: '$0 · 0m', measure: 'money' as const, goalLevel: null, goalPercent: null, days: [] },
    };
    android.widgets!.update(snapshot);
    expect(bridge.updateWidgets).toHaveBeenCalledWith(JSON.stringify(snapshot));
    const link = { uid: 'bea', epoch: 1, deviceId: 'phone', refreshToken: 'r', apiKey: 'k', projectId: 'p' };
    android.backgroundSync!.set(link);
    expect(bridge.setBackgroundSync).toHaveBeenCalledWith(JSON.stringify(link));
    android.backgroundSync!.setTimerNotice(false);
    expect(bridge.setBackgroundTimerNotice).toHaveBeenCalledWith(false);
    android.backgroundSync!.clear();
    expect(bridge.clearBackgroundSync).toHaveBeenCalledTimes(1);
    android.haptics!('start');
    expect(bridge.haptic).toHaveBeenCalledWith('start');
    const progress = vi.fn();
    const updated = android.appUpdate!.download('4.9.0', progress);
    expect(bridge.downloadUpdate).toHaveBeenCalledWith('4.9.0');
    window.__taskmintUpdate!({ downloaded: 10, total: null });
    window.__taskmintUpdate!({ downloaded: 20, total: 20 });
    expect(progress.mock.calls).toEqual([[{ downloaded: 10, total: null }], [{ downloaded: 20, total: 20 }]]);
    window.__taskmintUpdate!({ done: true });
    await expect(updated).resolves.toBeUndefined();
    const failed = android.appUpdate!.download('4.9.0', progress);
    window.__taskmintUpdate!({ error: 'GitHub answered 404.' });
    await expect(failed).rejects.toBe('GitHub answered 404.');
    android.edgeSwipe!.setArea({ left: 0, top: 500, width: 24, height: 200 });
    android.edgeSwipe!.setArea(null);
    expect(bridge.setEdgeSwipeArea.mock.calls).toEqual([
      [0, 500, 24, 200],
      [0, 0, 0, 0],
    ]);
    // A desktop has none of them
    const { platform: desktop } = createTauriBackend({ runtime: 'desktop', dataLocation: 'local' });
    expect([desktop.appShortcuts, desktop.widgets, desktop.haptics, desktop.edgeSwipe, desktop.appUpdate]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("counts usage through Android's native analytics in a release, and the desktop has none", () => {
    const bridge = { setEnabled: vi.fn(), screen: vi.fn() };
    vi.stubGlobal('TaskMintAnalytics', bridge);
    vi.stubEnv('TASKMINT_ENV', 'production');
    onTestFinished(() => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });
    const android = createTauriBackend({ runtime: 'mobile', dataLocation: 'local' });
    android.platform.analytics!.setEnabled(false);
    android.platform.analytics!.screen('tasks');
    expect(bridge.setEnabled).toHaveBeenCalledWith(false);
    expect(bridge.screen).toHaveBeenCalledWith('tasks');
    expect(createTauriBackend({ runtime: 'desktop', dataLocation: 'local' }).platform.analytics).toBeUndefined();
  });

  it('offers no analytics on an Android dev build, whose Gradle build switches them off', () => {
    vi.stubGlobal('TaskMintAnalytics', { setEnabled: vi.fn(), screen: vi.fn() });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    expect(import.meta.env.TASKMINT_ENV).toBe('dev');
    expect(createTauriBackend({ runtime: 'mobile', dataLocation: 'local' }).platform.analytics).toBeUndefined();
  });

  describe('Google sign-in', () => {
    it("goes through the desktop's browser when the build has a client, and isn't there without one", async () => {
      mockInvoke.mockResolvedValueOnce({ idToken: 'id-token' });
      const desktop = createTauriBackend(
        { runtime: 'desktop', dataLocation: 'local' },
        { clientId: 'client', clientSecret: 'secret' }
      );
      expect(await desktop.platform.googleSignIn!('dark')).toBe('id-token');
      // With the app's theme, for the page the browser comes back to
      expect(dispatched()).toEqual([
        ['google_sign_in', { clientId: 'client', clientSecret: 'secret', colorMode: 'dark' }],
      ]);
      expect(platform.googleSignIn).toBeUndefined();
    });

    it("uses Android's account picker through the bridge MainActivity adds", async () => {
      expect(createTauriBackend({ runtime: 'mobile', dataLocation: 'local' }).platform.googleSignIn).toBeUndefined();
      const start = vi.fn();
      vi.stubGlobal('TaskMintGoogleSignIn', { start });
      onTestFinished(() => {
        vi.unstubAllGlobals();
        delete window.__taskmintGoogleSignIn;
      });
      const android = createTauriBackend({ runtime: 'mobile', dataLocation: 'local' });

      const signedIn = android.platform.googleSignIn!('light');
      expect(start).toHaveBeenCalledTimes(1);
      window.__taskmintGoogleSignIn!({ idToken: 'android-token' });
      expect(await signedIn).toBe('android-token');

      const cancelled = android.platform.googleSignIn!('light');
      window.__taskmintGoogleSignIn!({ error: 'Google sign-in was cancelled.' });
      await expect(cancelled).rejects.toBe('Google sign-in was cancelled.');
    });
  });
});
