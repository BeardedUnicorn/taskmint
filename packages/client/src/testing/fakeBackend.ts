/**
 * A Backend for tests: every command and platform call is a vitest mock, and
 * `emit` delivers an event to whatever subscribed. Defaults match a desktop
 * with nothing in it: commands resolve to undefined, dialogs are cancelled,
 * no OS notification shows (nor is any set for later), and every optional
 * platform feature is present (pass `without` to leave some out;
 * `laterNotifications` is a phone's notifications: schedule, cancel,
 * setWithdrawalNotice and askPermission; `notificationTaps` is takeOpened,
 * which a browser lacks).
 * `pressBack` is Android's back gesture, and `changeInsets`
 * its keyboard or navigation bar changing.
 */

import { vi, type Mock } from 'vitest';
import type {
  AnalyticsPlatform,
  AppShortcutsPlatform,
  AppUpdatePlatform,
  BackButtonPlatform,
  Backend,
  Capabilities,
  EdgeSwipePlatform,
  FilePlatform,
  FolderBackupPlatform,
  IdlePlatform,
  NotificationPlatform,
  Platform,
  SplashScreenPlatform,
  SystemBarsPlatform,
  TrayPlatform,
  WidgetsPlatform,
  BackgroundSyncPlatform,
  HapticKind,
} from '../backend/types';
import type { AppFolder, AppInfo, AppLink, CaptureServerStatus } from '@taskmint/contracts';

type Mocked<T> = {
  [K in keyof T]-?: NonNullable<T[K]> extends (...args: infer A) => infer R ? Mock<(...args: A) => R> : never;
};

export interface FakePlatform extends Platform {
  files: Mocked<FilePlatform>;
  notifications: Mocked<NotificationPlatform>;
  idle: Mocked<IdlePlatform>;
  folderBackups: Mocked<FolderBackupPlatform>;
  tray: Mocked<TrayPlatform>;
  systemBars: Mocked<SystemBarsPlatform>;
  splashScreen: Mocked<SplashScreenPlatform>;
  backButton: Mocked<BackButtonPlatform>;
  appShortcuts: Mocked<AppShortcutsPlatform>;
  widgets: Mocked<WidgetsPlatform>;
  backgroundSync: Mocked<BackgroundSyncPlatform>;
  haptics: Mock<(kind: HapticKind) => void>;
  edgeSwipe: Mocked<EdgeSwipePlatform>;
  appUpdate: Mocked<AppUpdatePlatform>;
  reveal: Mock<(path: string) => Promise<void>>;
  captureStatus: Mock<() => Promise<CaptureServerStatus>>;
  googleSignIn: Mock<(theme: 'light' | 'dark') => Promise<string>>;
  analytics: Mocked<AnalyticsPlatform>;
  appInfo: Mock<() => Promise<AppInfo>>;
  openLink: Mock<(link: AppLink) => Promise<void>>;
  openFolder: Mock<(folder: AppFolder) => Promise<void>>;
}

/**
 * A Backend whose `call` and `subscribe` are loosely typed mocks, so a test
 * can make any command return anything (installFakeBackend hands it over as
 * a Backend).
 */
export interface FakeBackend extends Omit<Backend, 'call' | 'subscribe'> {
  capabilities: Capabilities;
  // Tests decide what each command returns
  call: Mock<(command: string, args?: Record<string, unknown>) => Promise<any>>;
  subscribe: Mock<(event: string, handler: (payload: any) => void) => () => void>;
  platform: FakePlatform;
  /** Delivers `payload` to every current subscriber of `event`. */
  emit(event: string, payload?: unknown): void;
  /** How many handlers listen to `event` now. */
  listenerCount(event: string): number;
  /** Presses Android's back: calls what listens to the back button now. */
  pressBack(): void;
  /** The system bars' insets changed (the keyboard came up, say): tells what listens. */
  changeInsets(): void;
}

export interface FakeBackendOptions {
  capabilities?: Partial<Capabilities>;
  /** Optional platform features this backend lacks (as on the web). */
  without?: ReadonlyArray<
    | 'idle'
    | 'folderBackups'
    | 'tray'
    | 'systemBars'
    | 'splashScreen'
    | 'backButton'
    | 'appShortcuts'
    | 'widgets'
    | 'backgroundSync'
    | 'haptics'
    | 'edgeSwipe'
    | 'appUpdate'
    | 'reveal'
    | 'captureStatus'
    | 'googleSignIn'
    | 'analytics'
    | 'appInfo'
    | 'openLink'
    | 'openFolder'
    | 'laterNotifications'
    | 'notificationTaps'
  >;
}

export function createFakeBackend({ capabilities, without = [] }: FakeBackendOptions = {}): FakeBackend {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const backHandlers = new Set<() => void>();
  const insetListeners = new Set<() => void>();

  const platform: FakePlatform = {
    files: {
      save: vi.fn(async () => null),
      openJson: vi.fn(async () => null),
    },
    notifications: {
      show: vi.fn(async () => false),
      setPreferences: vi.fn(async () => undefined),
      schedule: vi.fn(async () => false),
      cancel: vi.fn(async () => undefined),
      setWithdrawalNotice: vi.fn(async () => undefined),
      askPermission: vi.fn(),
      takeOpened: vi.fn(async () => null),
    },
    idle: {
      isSupported: vi.fn(async () => true),
      setSettings: vi.fn(async () => undefined),
      getPending: vi.fn(async () => null),
      resolve: vi.fn(async () => undefined),
    },
    folderBackups: {
      defaultFolder: vi.fn(async () => null),
      pickFolder: vi.fn(async () => null),
      validateFolder: vi.fn(async () => ({ isValid: true })),
      write: vi.fn(async () => ({ success: true, timestamp: new Date().toISOString() })),
      list: vi.fn(async () => []),
      read: vi.fn(async () => '{}'),
    },
    tray: {
      setToday: vi.fn(async () => undefined),
      setWithdrawal: vi.fn(async () => undefined),
    },
    systemBars: {
      setTheme: vi.fn(),
      bottomInset: vi.fn(() => 0),
      keyboardInset: vi.fn(() => 0),
      onInsetsChange: vi.fn((listener: () => void) => {
        insetListeners.add(listener);
        return () => {
          insetListeners.delete(listener);
        };
      }),
    },
    splashScreen: {
      hide: vi.fn(),
    },
    backButton: {
      listen: vi.fn(async (handler: () => void) => {
        backHandlers.add(handler);
        return () => {
          backHandlers.delete(handler);
        };
      }),
      leaveApp: vi.fn(),
    },
    appShortcuts: {
      set: vi.fn(),
    },
    widgets: {
      update: vi.fn(),
    },
    backgroundSync: {
      set: vi.fn(),
      clear: vi.fn(),
      setTimerNotice: vi.fn(),
    },
    haptics: vi.fn(),
    edgeSwipe: {
      setArea: vi.fn(),
    },
    appUpdate: {
      download: vi.fn(async () => undefined),
    },
    reveal: vi.fn(async () => undefined),
    captureStatus: vi.fn(async () => ({ running: true, port: 43117, warning: null })),
    googleSignIn: vi.fn<(theme: 'light' | 'dark') => Promise<string>>(async () => 'google-id-token'),
    analytics: {
      setEnabled: vi.fn(),
      screen: vi.fn(),
    },
    appInfo: vi.fn(async () => ({
      version: '1.2.3',
      os: 'macos',
      arch: 'aarch64',
      dataDir: '/Users/me/Library/Application Support/com.taskmint.desktop',
      logDir: '/Users/me/Library/Logs/com.taskmint.desktop',
    })),
    openLink: vi.fn(async () => undefined),
    openFolder: vi.fn(async () => undefined),
  };
  for (const feature of without) {
    if (feature === 'notificationTaps') {
      delete (platform.notifications as Partial<FakePlatform['notifications']>).takeOpened;
    } else if (feature === 'laterNotifications') {
      delete (platform.notifications as Partial<FakePlatform['notifications']>).schedule;
      delete (platform.notifications as Partial<FakePlatform['notifications']>).cancel;
      delete (platform.notifications as Partial<FakePlatform['notifications']>).setWithdrawalNotice;
      delete (platform.notifications as Partial<FakePlatform['notifications']>).askPermission;
    } else {
      delete platform[feature];
    }
  }

  return {
    capabilities: { runtime: 'desktop', dataLocation: 'local', ...capabilities },
    call: vi.fn(async () => undefined),
    subscribe: vi.fn((event: string, handler: (payload: unknown) => void) => {
      const handlers = listeners.get(event) ?? new Set();
      handlers.add(handler);
      listeners.set(event, handlers);
      return () => {
        handlers.delete(handler);
      };
    }),
    platform,
    emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) handler(payload);
    },
    listenerCount(event) {
      return listeners.get(event)?.size ?? 0;
    },
    pressBack() {
      for (const handler of [...backHandlers]) handler();
    },
    changeInsets() {
      for (const listener of [...insetListeners]) listener();
    },
  };
}
