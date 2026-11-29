/**
 * The Notifications settings: what reaches the system's notification
 * centre, saved as each switch changes, and a test notification.
 */

import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotificationSettingsSection } from '../NotificationSettingsSection';
import { NOTIFICATION_PREFERENCES_KEY } from '../../../../notifications/preferences';
import { fakeBackend, installFakeBackendForTest } from '../../../../testing';

const mockNotify = vi.fn();
vi.mock('../../../../contexts/NotificationContext', () => ({ useNotification: () => ({ notify: mockNotify }) }));

const saved = () => JSON.parse(localStorage.getItem(NOTIFICATION_PREFERENCES_KEY)!).data;
const toggle = (name: string) => screen.getByRole('switch', { name });

beforeEach(() => {
  localStorage.clear();
});

describe('NotificationSettingsSection', () => {
  it('saves each switch as it changes', () => {
    render(<NotificationSettingsSection />);

    fireEvent.click(toggle('Play a sound'));
    fireEvent.click(toggle('Long-run reminder'));
    fireEvent.click(toggle('Automatic backup saved'));
    fireEvent.click(toggle('End-of-day summary'));

    expect(saved()).toMatchObject({ sound: true, longRunReminder: false, backupSuccess: true, dailySummary: false });
    // With the summary off, its time is too
    expect(screen.getByLabelText('Send at')).toBeDisabled();
  });

  it('turns every system notification off at once', () => {
    render(<NotificationSettingsSection />);

    fireEvent.click(toggle('System notifications'));

    expect(saved().desktopEnabled).toBe(false);
    for (const name of ['Play a sound', 'Long-run reminder', 'Errors while TaskMint is in the background']) {
      expect(toggle(name)).toBeDisabled();
    }
  });

  it('keeps the summary time only when it is a whole time', () => {
    render(<NotificationSettingsSection />);
    const time = screen.getByLabelText('Send at');

    fireEvent.change(time, { target: { value: '19:30' } });
    expect(saved().dailySummaryTime).toBe('19:30');

    fireEvent.change(time, { target: { value: '' } });
    expect(saved().dailySummaryTime).toBe('19:30');
  });

  it('sends a test notification, kept out of the history', () => {
    render(<NotificationSettingsSection />);

    fireEvent.click(screen.getByRole('button', { name: /test notification/i }));
    expect(mockNotify).toHaveBeenCalledWith(expect.objectContaining({ category: 'test', history: false }));
    // A phone asks to be let notify first
    expect(fakeBackend().platform.notifications.askPermission).toHaveBeenCalled();
  });

  it("lists every kind on a desktop, in the desktop's words", () => {
    render(<NotificationSettingsSection />);
    for (const name of [
      'Long-run reminder',
      'Timer paused while you were away',
      'Work logs from the browser',
      'Automatic backup failed',
      'Automatic backup saved',
    ]) {
      expect(toggle(name)).toBeInTheDocument();
    }
    expect(screen.getByText(/hidden in the tray/)).toBeInTheDocument();
    expect(screen.getByText('Nothing appeared? Check System Settings → Notifications → TaskMint.')).toBeInTheDocument();
  });

  it("leaves out what a phone can't send, and says where Android keeps notifications", () => {
    installFakeBackendForTest({
      capabilities: { runtime: 'mobile' },
      without: ['idle', 'folderBackups', 'tray', 'reveal', 'captureStatus', 'openFolder'],
    });
    localStorage.setItem('inactivitySettings', JSON.stringify({ version: 1, data: { longRunHours: 0 } }));
    render(<NotificationSettingsSection />);

    for (const name of [
      'Timer paused while you were away',
      'Work logs from the browser',
      'Automatic backup failed',
      'Automatic backup saved',
    ]) {
      expect(screen.queryByRole('switch', { name })).not.toBeInTheDocument();
    }
    for (const name of [
      'Long-run reminder',
      'Daily goal milestones',
      'End-of-day summary',
      'Errors while TaskMint is in the background',
    ]) {
      expect(toggle(name)).toBeInTheDocument();
    }
    // A phone sets its alarm itself: the hours are here, with no Idle section
    expect(screen.getByText('When a timer has run this long straight, in case it was forgotten.')).toBeInTheDocument();
    // Its switch is the on and off: no hours shows the default
    expect(screen.getByRole('combobox', { name: 'After' })).toHaveTextContent('4 hours');
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'After' }));
    fireEvent.click(screen.getByRole('option', { name: '6 hours' }));
    expect(JSON.parse(localStorage.getItem('inactivitySettings')!).data).toMatchObject({ longRunHours: 6 });
    expect(screen.queryByText(/tray|window/)).not.toBeInTheDocument();
    expect(screen.getByText(/messages appear at the bottom of the screen/)).toBeInTheDocument();
    // Android sets each group's sound itself
    expect(screen.queryByRole('switch', { name: 'Play a sound' })).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "Sounds and pop-ups for Reminders and Activity are in your phone's Settings → Apps → TaskMint → Notifications. Nothing appeared? Check there too."
      )
    ).toBeInTheDocument();
  });

  it("keeps a phone's next withdrawal in its notifications, from the chosen time before", () => {
    installFakeBackendForTest({
      capabilities: { runtime: 'mobile' },
      without: ['idle', 'folderBackups', 'tray', 'reveal', 'captureStatus', 'openFolder'],
    });
    render(<NotificationSettingsSection />);
    const lead = () => screen.getByRole('combobox', { name: 'Show it' });
    expect(toggle('Persistent withdrawal notification')).not.toBeChecked();
    expect(lead()).toHaveTextContent('12 hours before');
    expect(lead()).toHaveAttribute('aria-disabled', 'true');

    fireEvent.click(toggle('Persistent withdrawal notification'));
    fireEvent.mouseDown(lead());
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([
      '1 hour before',
      '3 hours before',
      '6 hours before',
      '12 hours before',
      '1 day before',
      '2 days before',
      '3 days before',
    ]);
    fireEvent.click(screen.getByRole('option', { name: '1 day before' }));
    expect(saved()).toMatchObject({ withdrawalNotice: true, withdrawalNoticeHours: 24 });

    // With system notifications off, it's off too
    fireEvent.click(toggle('System notifications'));
    expect(toggle('Persistent withdrawal notification')).toBeDisabled();
    expect(lead()).toHaveAttribute('aria-disabled', 'true');
  });

  it("offers no withdrawal notice where the system can't keep one up", () => {
    installFakeBackendForTest({ without: ['laterNotifications'] });
    render(<NotificationSettingsSection />);
    expect(screen.queryByRole('switch', { name: 'Persistent withdrawal notification' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Show it' })).not.toBeInTheDocument();
  });

  it('speaks of the page and the browser on the web', () => {
    installFakeBackendForTest({
      capabilities: { runtime: 'web', dataLocation: 'cloud' },
      without: ['idle', 'folderBackups', 'tray', 'reveal', 'captureStatus', 'openFolder'],
    });
    render(<NotificationSettingsSection />);
    expect(screen.getByText(/in the corner of the page/)).toBeInTheDocument();
    expect(screen.getByText('Turn off to keep every message inside the page.')).toBeInTheDocument();
    expect(
      screen.getByText('Nothing appeared? Check that your browser lets this site show notifications.')
    ).toBeInTheDocument();
  });
});
