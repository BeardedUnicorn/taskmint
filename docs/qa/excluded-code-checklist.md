# Excluded-code QA checklist

The coverage gate leaves out the files listed below
([coverage-policy.json](../../coverage-policy.json),
[docs/coverage-policy.md](../coverage-policy.md)). They need a real event loop,
a UI session or an OS prompt, so no test runs them. By rule they only make
calls, and every decision lives in tested code. That leaves the calls
themselves, which this checklist checks by hand.

Run it before a release, and after any change to one of these files, to the
Tauri or plugin versions, or to the `Platform` trait they implement.

| File | What it does | Section |
|---|---|---|
| `apps/desktop/src-tauri/src/app.rs` | the Tauri builder: plugins, setup, window events, the run loop | [Startup and wiring](#startup-and-wiring-apprs) |
| `apps/desktop/src-tauri/src/platform/os.rs` | `TauriPlatform`: events, notifications, dialogs, reveal and open, the window, the tray, the updater | [The platform](#the-platform-platformosrs), [Updates](#updates-platformosrs) |
| `apps/desktop/src-tauri/src/main.rs` | calls `taskmint_lib::run`; no console window on Windows | [Windows and Linux](#windows-and-linux) |
| `apps/desktop/src-tauri/gen/android/…/MainActivity.kt` | the launch screen, and the webview's bridges: launch screen, system bars, Google sign-in, analytics (Kotlin isn't measured) | [Android](#android) |
| `apps/desktop/src-tauri/gen/android/…/Reminders.kt` | the reminders' alarms (the withdrawal, a long run, the summary, the goal's milestones), kept to set again after a restart or a force stop (Kotlin isn't measured) | [Android](#android) |
| `apps/desktop/src-tauri/gen/android/…/WidgetSync.kt` | the widgets' and the timer notification's check of the figures other devices publish, with the app closed: the kept token, the read, when figures are taken (Kotlin isn't measured) | [Android](#android) |
| `apps/desktop/src-tauri/gen/android/…/WidgetPush.kt` | the push message that the published widgets changed, and the phone's push address (Kotlin isn't measured) | [Android](#android) |
| `apps/functions/src/index.ts` | the Cloud Function's registration and its Firestore and Cloud Messaging calls | [Android](#android) |
| cloud sync against the real Firebase project | the tested engine and rules, on Google's servers and in real webviews | [Cloud sync](#cloud-sync) |
| desktop `cfg(target_os = "windows" \| "linux")` code | not compiled on the macOS coverage run | [Windows and Linux](#windows-and-linux) |

## Before you start

- **Most of this runs beside the installed TaskMint.** A build you make is a
  dev build, "TaskMint Dev" (`com.taskmint.desktop.dev`), with its own data
  folder, single-instance lock, `taskmint-dev://` links and capture port
  43127, on the dev Firebase project (the README's "Dev environment"). The
  items about the real app's identity (the pre-2.1 move, `taskmint://`,
  port 43117, updates from GitHub) need a production build: quit the
  installed TaskMint, then
  `cd apps/desktop && TASKMINT_ENV=production pnpm tauri build --config src-tauri/tauri.production.conf.json`.
- **Back up the data folder** before trying a production build: `~/Library/Application Support/com.taskmint.desktop/`
  (`com.taskmint.app/` before 2.1).
- **Use a dev build with its own data for most of this:**
  `TASKMINT_DATA_DIR=$HOME/tmp/taskmint-qa pnpm tauri dev`. That build uses
  the folder you give it, so the installed app's data is left alone.
- **Use the bundled app (`pnpm tauri build`, then open the `.dmg`) for deep
  links.** On macOS, a scheme is registered only by an installed bundle (a
  dev bundle's is `taskmint-dev://`).

Note anything that fails with the build, the OS version and what you saw.

## Startup and wiring (app.rs)

- [ ] **Launch.** The window opens, the tray icon appears, and your tasks and
      sessions load.
- [ ] **Second launch.** Launching again while it runs brings the first window
      forward and starts no second app (single-instance, the first plugin).
- [ ] **Close to tray.** Closing the window hides it. A running timer keeps
      counting in the tray, and the tray menu still works. Clicking the Dock
      icon brings the window back.
- [ ] **Quit.** Tray → Quit ends the app.
- [ ] **Window size, position and maximized.** On a first launch (no
      `.window-state.json` in the app's config folder: on macOS
      `~/Library/Application Support/com.taskmint.desktop`, a dev build's
      `com.taskmint.desktop.dev`) the window is 1620×1000 and centered. Move
      and resize it, quit from the tray and launch again: it comes back
      where it was, at that size, without first showing at the default
      size. Again after closing it to the tray first, and after an update's
      restart. Maximize it, quit and launch: it opens maximized, and
      un-maximizing gives the size it had before. Move it to a second
      display, quit, disconnect the display and launch: the window is on
      the remaining display.
- [ ] **Tray menu.** Start a task from the tray's menu, then pause and stop it.
      The window shows each change at once (menu events reach
      `tray::handle_menu_event`, and the change is emitted to the webview).
- [ ] **Logs.** `~/Library/Logs/com.taskmint.desktop/` (a dev build's:
      `com.taskmint.desktop.dev/`) has today's log at `info` and above; a
      debug build adds `debug`.
- [ ] **Capture server.** `curl -s http://127.0.0.1:43117/api/health` (43127
      for a dev build) answers `{"app":"TaskMint","version":…}` with the
      app's version.
- [ ] **Capture server in use.** Quit the app, run `nc -l 43117` (43127) in a terminal,
      and launch. Payouts warns that the browser capture server couldn't
      start; the rest of the app works. Stop `nc` and relaunch.
- [ ] **Idle monitor.** Turn on idle detection with a 1-minute threshold, then
      start a timer and leave the keyboard and mouse alone for over a minute.
      The timer pauses as of when input stopped; on your return the app comes
      forward and asks what to do with the away time.
- [ ] **Dev data folder.** With `TASKMINT_DATA_DIR` set, the dev build's data
      is in that folder and its log in `logs/` there. A release build ignores
      the variable.
- [ ] **Dev beside production.** With the installed TaskMint running,
      `pnpm tauri dev` opens a second app titled "TaskMint Dev", with its
      data in `~/Library/Application Support/com.taskmint.desktop.dev/`.
      Each has its own window, tray icon and capture port, and quitting one
      leaves the other running.
- [ ] **Mixed builds refuse to start.** `TASKMINT_ENV=production pnpm tauri
      dev` (production's Firebase in the dev app), and, with the installed
      TaskMint quit, `pnpm tauri dev --config src-tauri/tauri.production.conf.json`
      (the real app on dev's), each stop at launch and log why.
- [ ] **Notification click.** With the window hidden to the tray, clicking a
      TaskMint notification (Settings → Notifications → Send test
      notification) brings the window forward. Check it in the bundled app:
      a dev build's notifications come from Terminal.

**Moving the pre-2.1 identifier's data (bundled app, once per Mac).** Back up
`~/Library/Application Support/com.taskmint.app/` and
`~/Library/WebKit/com.taskmint.app/` first, and quit the old version.
- [ ] The first launch moves both folders to `com.taskmint.desktop`: tasks,
      sessions and work logs are there, and so are settings kept in the
      webview (the funds-release delay, idle settings). The log names each
      move.
- [ ] A second launch moves nothing.
- [ ] macOS asks again for notification permission (granted per identifier).

**Deep links (bundled app):**
- [ ] With the app quit, `open 'taskmint://capture-pending'` launches it and
      shows the window.
- [ ] With the app running and its window hidden, the same command brings
      the window forward.
- [ ] An import link from the extension (turn the capture server off by
      quitting the app first, then open the payments page) launches the app,
      and the payload waits in Payouts for review ("arrived by link").

## The platform (platform/os.rs)

- [ ] **Events.** Covered by "Tray menu" above.
- [ ] **Notifications.** Settings → Notifications → Send test notification
      shows an OS notification. With "Play a sound" on, it plays (Glass on
      macOS).
- [ ] **Save dialog.** Settings → Data Management → Export opens an "Export
      Data" save dialog with a JSON filter and a name like
      `taskmint_export_20261028_141500.json`. Cancelling says the export was
      cancelled, without an error.
- [ ] **Open folder.** After an export is saved, its folder opens in Finder.
- [ ] **Open dialog.** Import opens a file picker that shows JSON files.
- [ ] **Folder picker.** Settings → Automatic Backups → choose a folder opens
      a folder picker.
- [ ] **Default backup folder.** A fresh data folder's backups default to
      `Backups` inside the data folder, and macOS never asks for access to
      Documents; settings saved with the old `~/Documents/TaskMint Backups`
      switch to it at the next launch.
- [ ] **Reveal.** After a backup, its notification's "Show in Finder" button
      reveals the file, selected, in Finder.
- [ ] **Bring the window forward.** Covered by "Second launch" and the deep
      links. A minimized window comes back too (Google sign-in, below).
- [ ] **Open in the browser.** Settings → Cloud sync → Continue with Google
      (a build with the Google client in `.env`) opens Google's sign-in in
      the default browser.
- [ ] **Tray menu.** Idle, it opens with a "Start a Timer" header and the
      tasks to start (a star on favorites), Choose Task…; with a timer, the
      task as its header, Pause or Resume, Stop and a Switch Task submenu;
      then Today, This Week and the next withdrawal, Open TaskMint,
      Settings… and Quit TaskMint. Each item does what it says (the rows open
      Home, Payouts and Settings). Renaming or archiving a task updates it
      without a restart.
- [ ] **Tray menu on macOS** (platform/macos_tray.rs). The headers are
      macOS's small section headers, the rows' figures are a second, smaller
      line, and the items have their SF Symbols where macOS draws menu
      images (macOS 27.2 draws none, for any app's status menu). Left open
      while a timer runs, Today's money counts up by the cent without the
      menu closing or changing width. Clicking the figures beside the icon
      opens the menu as the icon does. On Windows and Linux the second line
      follows the title on the same line.
- [ ] **Tray icon.** On macOS the menu-bar icon is the one-color leaf, about
      as tall as the system's icons beside it, black on a light menu bar and
      white on a dark one; on Windows and Linux it's the app icon.
- [ ] **Tray status.** While a timer runs, the tooltip names the task and
      says it's running, and on macOS today's time and money show beside the
      icon (`3:12 · ~$400`) without nudging the icons beside it as they
      count. Paused, the icon and title dim. Stopping clears the title.
- [ ] **Tray double-click** (Windows and Linux) shows the window.
- [ ] **Version.** The capture server's `/api/health` reports the version in
      `apps/desktop/package.json`.
- [ ] **Tray names.** A task named `R&D` reads `R&D` in the tray (its header
      while it runs, and the tasks to start).

## The menu bar (app.rs, platform/os.rs)

- [ ] **macOS menus.** TaskMint, File, Edit, View, Timer, Window, Help, and
      none of Tauri's default menu. The Window menu lists the window, and Help
      has macOS's search field.
- [ ] **Windows menus.** File, View, Timer, Help across the top of the window
      from its first paint (no jump), dark in dark mode and following a mode
      switch while the app runs; Alt+F opens File. Linux and Android show no
      menu bar.
- [ ] **Each item** does what it says, and brings forward a window that was
      hidden to the tray first: About TaskMint and Check for Updates… open
      About (the latter checking), Settings…, Cloud Sync…, New Task, Start
      Work…, Add Time…, Import Work Logs…, each page, Command Palette…,
      What's New, Keyboard Shortcuts.
- [ ] **Shortcuts act once.** With the page focused, ⌘1–⌘7, ⌘N, ⇧⌘N, ⇧⌘P,
      ⌘, and ⌘K each act exactly once, and do nothing with a dialog open (the
      menu's title flashes). On Windows, Ctrl+… act once and the menus show
      their keys.
- [ ] **Edit.** ⌘C, ⌘V, ⌘X, ⌘A and ⌘Z work in a text field.
- [ ] **Timer items** are disabled with no timer, read Pause “Task” / Resume
      “Task” / Stop “Task” as the timer changes (from the app and from the
      tray too), an open Timer menu stays open while they change, and
      Resume on a timer idle detection paused opens the window to ask.
- [ ] **System items.** ⌘W hides the window to the tray (the timer keeps
      running; the Dock brings it back); ⌘Q, ⌘H, ⌥⌘H, Show All, ⌘M, Zoom and
      ⌃⌘F work. Exit on Windows quits.
- [ ] **Help.** TaskMint Help opens the README and Report a Problem… a new
      issue on GitHub. Show Data Folder and Show Logs Folder open the data
      folder (or `TASKMINT_DATA_DIR`) and the logs
      (`~/Library/Logs/com.taskmint.desktop`, or
      `%LOCALAPPDATA%\com.taskmint.desktop\logs`).
- [ ] **No menu bar.** With rendering forced to fail, the log says "keeping
      the default menu" and the app works with Tauri's default menu.

## About (platform/os.rs)

- [ ] **About TaskMint** shows the version and release date. Its Check for
      updates reports what it found; TaskMint on GitHub, Report a problem,
      Show data folder and Show logs folder open; Copy diagnostics puts the
      version, system, folders and sync status (no email) on the clipboard.
- [ ] **On a phone,** About's links open in the browser, and there are no
      folder buttons.

## Updates (platform/os.rs)

An update needs a release build and a feed newer than it. Try it on a build
with its own identifier, so the installed app and its data are left alone, and against a local feed signed with a throwaway key (the
real key never leaves CI). Every file goes in one scratch folder, `$S`:

1. **A key:** `pnpm --filter @taskmint/desktop exec tauri signer generate --ci -p "" -w $S/test.key`.
2. **Two configs**, `$S/config-old.json` and `$S/config-new.json`, alike but
   for `version` (`2.2.0` and `2.2.99`, say):

   ```json
   {
     "productName": "TaskMint Update Test",
     "version": "2.2.0",
     "identifier": "com.taskmint.updatetest",
     "plugins": {
       "deep-link": { "desktop": { "schemes": ["taskmint-updatetest"] } },
       "updater": {
         "pubkey": "<the contents of $S/test.key.pub>",
         "endpoints": ["http://127.0.0.1:8765/latest.json"],
         "dangerousInsecureTransportProtocol": true
       }
     },
     "bundle": { "createUpdaterArtifacts": true, "targets": ["app"] }
   }
   ```

3. **Both builds**, from `apps/desktop` with
   `TAURI_SIGNING_PRIVATE_KEY=$S/test.key TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""`.
   Run `pnpm tauri build --config $S/config-old.json`, and copy
   `target/release/bundle/macos/TaskMint Update Test.app` to `$S/install/`.
   Then run `pnpm tauri build --config $S/config-new.json`, and copy its
   `TaskMint Update Test.app.tar.gz` and `.sig` to `$S/feed/`.
4. **The feed:** in `$S/feed/latest.json`, put `"version": "2.2.99"`, some
   `"notes"`, and
   `"platforms": { "darwin-aarch64": { "url": "http://127.0.0.1:8765/TaskMint%20Update%20Test.app.tar.gz", "signature": "<the .sig's contents>" } }`.
   Serve it with `python3 -m http.server 8765 --bind 127.0.0.1 -d $S/feed`.
5. **Open** `$S/install/TaskMint Update Test.app`. Afterwards, delete `$S`,
   `~/Library/Application Support/com.taskmint.updatetest`,
   `~/Library/Logs/com.taskmint.updatetest` and
   `~/Library/WebKit/com.taskmint.updatetest`.

- [ ] **Automatic check.** About 10 seconds after launch, the dialog says
      TaskMint 2.2.99 is available and that you have 2.2.0, with the notes.
      Later closes it.
- [ ] **Check now.** Settings → Updates → Check for updates opens the dialog
      again. Stop the feed and check again: the section says why it couldn't
      check. Turning off "Check for updates automatically" survives a
      relaunch.
- [ ] **Install.** Start a timer, then click Download and install. The
      progress shows MB downloaded, then "Installing…". The app restarts as
      2.2.99: Check for updates now says it's up to date, and the timer is
      still running. The bundle's `Contents/Info.plist` says 2.2.99.
- [ ] **Bad signature.** Change a character in the feed's `signature` and try
      again from the old build. The dialog says the update couldn't be
      installed, and the app stays as it was.
- [ ] **In the tray.** With the window closed to the tray when the launch
      check finds the update, an OS notification says it's available.
      Clicking it opens the window on the dialog.
- [ ] **Dev build.** In `pnpm tauri dev`, or a dev bundle, Settings →
      Updates → Check for updates says dev builds don't update, and no
      automatic check offers one.
- [ ] **A real release.** After a release, an install of the version before
      it finds and installs it from GitHub.

## Cloud sync

With the bundled desktop app on a scratch data folder
(`TASKMINT_DATA_DIR`), the Android APK, and the web app, all signed in to
one test account of your own. Dev builds use the dev project, and its web
app at https://taskmint-dev.web.app (after `pnpm deploy:dev`); releases use
the real one:

- [ ] **Sign in by email** on the desktop: Settings → Cloud sync shows
      "Signed in as …" and "Up to date".
- [ ] **Google on the desktop:** Continue with Google opens the browser;
      after choosing the account, the page says "You're signed in" in
      TaskMint's look and the app's light or dark mode, TaskMint comes to the
      front (or, where the browser keeps the focus, the browser asks to open
      TaskMint, and accepting brings it forward), and the app is signed in.
      The same with the window minimized, and with it closed to the tray.
      Cancelling on Google's page says "Sign-in cancelled" there and the
      sign-in was cancelled in the app; closing the tab instead times out
      after 5 minutes. A second sign-in in Chrome, after ticking "Always
      allow", opens TaskMint without asking.
- [ ] **Both have data:** signing in on a device with data, to an account
      with data, asks Merge them / Use the cloud's data.
- [ ] **A change travels:** a task made on the desktop shows on the phone
      and in the web app within seconds, and the other way round.
- [ ] **A phone timer** shows in the desktop's tray, and the desktop's idle
      detection doesn't pause it.
- [ ] **Offline:** with a device offline, start a timer and edit a task;
      back online, both arrive, and only one timer is left running.
- [ ] **Sign out** (Settings → Cloud sync, or the ⌘K palette) asks first,
      keeps the device's data and signs it out; the sidebar's sync line
      says Not signed in.
- [ ] **Another account:** signed out of one test account, signing in to
      a second, empty one asks Add it to this account / Start empty.
- [ ] **Delete cloud data** (on a test account): every device says the
      cloud data was deleted and keeps its data; **Sync again** uploads it.
- [ ] **The web app on Hosting** (after a deploy): https://taskmint-f9a05.web.app
      opens to sign-in, Continue with Google signs in through the popup, and
      the browser console shows no Content Security Policy errors.

## Android

On a phone with Google Play services, with the release APK:

- [ ] **Google sign-in:** Settings → Cloud sync → Continue with Google shows
      Android's account sheet and signs in. (A debug APK works too: both
      keys' SHA-1s are registered.)
- [ ] **Analytics:** with Settings → Privacy → Share usage statistics on,
      page views reach Firebase (Analytics → DebugView, after
      `adb shell setprop debug.firebase.analytics.app com.taskmint.android`);
      off, they stop.
- [ ] **Launch screen:** a cold start (swipe TaskMint out of Recents, then
      open it from the launcher) shows the leaf on teal, with the TaskMint
      wordmark at the bottom on Android 12 and later, until the app fades in.
      No black or white screen between them.
- [ ] **Status bar** follows the app's theme, light and dark, once the launch
      screen has gone (its icons are light on the teal while it shows).
- [ ] **Notification channels:** App info → Notifications lists Running
      timer, Reminders and Activity, and no "Default". A test notification
      (Settings → Notifications) shows the leaf, not an "i".
- [ ] **A tap opens its page:** a withdrawal reminder (set one a minute out,
      then leave the app) opens Payouts when tapped, with the app in the
      background and after `adb shell am kill` (a cold start).
- [ ] **A reminder survives a restart:** set a withdrawal reminder a few
      minutes out, `adb reboot`, unlock and don't open TaskMint. After the
      unlock, `adb shell dumpsys alarm | grep -A4 ReminderAlarm` lists its
      alarm, and it arrives on time and opens Payouts. Remove the schedule
      before a restart and nothing arrives after it. With the phone off past
      the reminder's time, it shows once the phone is unlocked. After
      `adb shell am force-stop`, opening TaskMint sets it again.
- [ ] **Running-timer notification:** starting work shows the task with
      today's time counting up and the money earned today, never the one
      timer's own time: Today and Earned figures on Android 17 (the status
      bar's chip counts today's time), "Today · 3:12:45" in the header over
      "~$45 earned today" before. Pause turns it to "Paused" with today's
      time standing still and Resume, Stop takes it down, and Switch task
      opens the Switch task dialog. Tapping it opens Sessions and it stays.
      After `am kill` and opening TaskMint again it's back. Swiped away, it
      returns at the next pause or resume. After `adb reboot` and an unlock
      the notification is back without opening TaskMint.
- [ ] **The timer's figures tick (Android 14 and later):** with a timer
      running on a task with a rate, the lock screen's notification shows
      Today as a clock ("3:12:45") and Earned to the cent ("~$45.37"), both
      moving each second, and so does the Today widget's money beside its
      clock. `adb shell dumpsys activity services <package> | grep
      TimerTicker` lists the service, and the notification's flags (`dumpsys
      notification --noredact`) have `FOREGROUND_SERVICE` beside
      `PROMOTED_ONGOING`. With the screen off its `mUpdateTimeMs` stands
      still; lit, it moves on each second. Pause stops the service and
      leaves the clock and the cents where they were; Resume starts it
      again, from the notification and from the widget. Stop takes the
      notification down. Swiped away, it stays gone and the service stops.
      After `adb shell am crash <package>` the notification is gone with
      the process and back within about two minutes, in whole dollars
      ("~$45", moving with each dollar earned) until TaskMint is opened or a
      button is tapped. After an update (`adb install -r`) and after a
      restart it ticks again without opening TaskMint.
- [ ] **Asked once, then shown:** on a fresh install, the first Start work
      asks to allow notifications; allowing shows the running timer's
      notification at once.
- [ ] **Reminder alarms:** with a goal and a running timer, `adb shell
      dumpsys alarm | grep taskmint` lists the summary, long-run and
      milestone alarms; pausing takes the long-run and milestone ones away.
      With TaskMint killed (`am kill`), or after `adb reboot` and an unlock,
      each still arrives at its time, and tapping the summary opens History.
- [ ] **Shortcuts:** long-pressing the icon offers Start for the top tasks,
      Add time and Payouts. Each opens TaskMint for it, the app killed or
      not. Start begins the task and shows Home.
- [ ] **Widgets:** all four are in the widget picker with a preview. With a
      timer running Today shows its task over today's time counting and the
      money earned today (the same figures as the notification), paused it
      says "Paused" with today's time still. Payouts says "Ready to
      withdraw" at the minute its time passes (`dumpsys alarm` lists an
      exact alarm for it). All follow the phone's light and dark mode, and
      at the largest font size (Settings → Display) no figure is cut
      through. A release build (R8, resource shrinking) draws them too.
- [ ] **Widget and notification buttons, without the app:** with TaskMint
      killed (`am kill`), Today's Start begins the task its card names,
      Pause and Resume act, and the notification's Pause, Resume and Stop
      do too; each shows on the widget and the notification within a second
      and TaskMint doesn't open. Opening TaskMint then shows the same timer
      on Home. The same with TaskMint left in the background for a few
      minutes. With another device's timer showing (started on the desktop,
      the phone's app closed), the buttons open TaskMint. Before any task
      has been used, Start opens the Start work dialog. A release build
      (R8) does all of this.
- [ ] **Widgets over midnight:** with TaskMint killed and the phone's date
      moved to tomorrow, Today says "Yesterday" with its clock and money
      standing still, This week's highlight moves to the new day, and the
      Calendar's does too; moved past Saturday, This week says "Last week".
- [ ] **Widgets with the app closed:** signed in on the phone and a
      desktop, with TaskMint killed on the phone (`am kill`), start a timer
      on the desktop. Within a quarter of an hour the Today widget counts it and the running timer's
      notification shows; stopping it on the desktop clears both at the next
      check. Opening TaskMint then shows one notification, and its Pause
      works. (WorkManager won't run the check before it's due, forced or
      not. On an emulator, `adb root` and `adb shell am broadcast -a
      android.intent.action.BOOT_COMPLETED -n
      <package>/com.taskmint.android.RemindersRestore` runs one now.)
- [ ] **…and when it shouldn't:** swiped away, that notification stays gone
      at the next check. With System notifications off (Settings →
      Notifications) the widgets follow and no notification shows. After
      Sign out, `dumpsys jobscheduler` lists no TaskMint job and the widgets
      stop following; so too after Delete cloud data on the desktop, once
      the phone's app has been opened. After `adb reboot` and an unlock the
      check runs again. A release build (R8) does all of this too.
- [ ] **Push:** on a phone or an emulator with Google Play services, on a
      project with the function deployed: once signed in,
      `users/{uid}/devices/{deviceId}` holds the phone's installation ID.
      With TaskMint killed, starting a timer on the desktop shows on the
      Today widget and in the notification within seconds, and the
      function's log says it told one phone; so too with the phone dozing
      (`adb shell dumpsys deviceidle force-idle`). Signing out deletes the
      `devices` document.
- [ ] **Haptics:** starting, pausing and stopping a timer buzz (Settings →
      Sound & vibration → touch feedback on).
- [ ] **Edge swipe:** with gesture navigation, a swipe in from the left edge
      just above the bottom tabs opens the menu; higher up, the same swipe is
      Back. The open menu swipes shut.
- [ ] **Update check:** a release older than the latest finds it (About →
      Check for updates). Download shows its progress in the dialog, then
      Android's installer opens (after allowing TaskMint to install apps,
      the first time), and installing keeps the data. With no network, the
      dialog says why and Open in browser hands the APK to the browser. A
      dev build says it doesn't update.
- [ ] **Advanced Protection:** with it on (Settings → Security & privacy),
      the update dialog shows the steps to turn it off instead of Download;
      Open Settings opens the phone's Security settings, and coming back
      with it off shows Download.

## Windows and Linux

These builds run code the macOS coverage run never compiles. Check them on
those systems before releasing there.

- [ ] **Windows installer** (`pnpm build:win`): it installs and launches with
      no console window (`windows_subsystem`), and its tray works.
- [ ] **Windows idle detection** (`GetLastInputInfo`): the idle-monitor check
      above.
- [ ] **Windows deep links:** the installer registers `taskmint://`, and a
      link opened while the app runs reaches the running app through
      single-instance.
- [ ] **Linux deep links:** `register_all` registers the scheme at startup.
- [ ] **Linux idle detection:** the platform has none, so the idle settings
      say idle time isn't available here.
- [ ] **Windows update:** an install of the version before a release finds
      it. Download and install runs the installer in passive mode (a progress
      window and no questions), and TaskMint starts again on the new version
      with its data.
