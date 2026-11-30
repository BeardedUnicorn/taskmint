# ADR 0008: Timer buttons that sync their change themselves

- **Status:** accepted (2026-11-29)
- **Amends:** [ADR 0005](0005-widget-push.md) decision 1 ("the phone reads
  figures, it doesn't sync") and [ADR 0006](0006-background-timer-buttons.md)
  decisions 4 and 5 and its first consequence, for the timer buttons only.
  Everything else the page syncs, as before.
- **Scope:** what the Android Today widget's Pause and Resume, and the
  running timer's notification's Pause, Resume and Stop, do with TaskMint
  closed, on the lock screen as on the home screen

## Context

The buttons act in the background (ADR 0006), but only on a timer the
phone's data has: cloud sync runs in the page, and the page isn't running
with TaskMint closed. A timer started or changed on the Mac or the web since
TaskMint was last opened on the phone isn't in the phone's data. The widget
shows it all the same, from the figures the other device published
(ADR 0005), so Pause opened TaskMint instead of pausing. On the lock screen
that means unlocking and watching the app open, for a button that says
Pause. And a pause made here reached the other devices only once TaskMint
was next opened on the phone: the Mac kept counting.

The user chose (2026-11-29) that the press read the cloud, pause, and send
the pause, so other devices stop within seconds, over the two alternatives:
keep a pause made here and apply it when TaskMint next opens, or act only
on the phone's own timers.

## Decisions

1. **The round is Rust's, next to the buttons' action**
   (`apps/desktop/src-tauri/src/headless/cloud.rs`). It reads everything
   written to `users/{uid}/data` since this device's cursor, hands it to
   core (`apply_sync_incoming`), runs the button's action
   (`headless::act`), and writes what `get_sync_outgoing` gives. It uses
   Firestore's REST API over the `ureq` + rustls the Android build already
   ships. Core's merge rules do all the merging: nothing in Kotlin reads or
   writes the data files.
2. **By the page's engine's rules** (packages/client/src/cloud):
   - A document's JSON goes in as the cloud has it and out as core gives
     it, never parsed and written again: echoes and `expects` compare
     hashes of those bytes.
   - A write replaces the cloud's copy only when that copy is one this
     device expects (`OutgoingDoc.expects`). The page checks that in a
     transaction; over REST each write carries a precondition instead (the
     document is still at the update time it was read at, or still
     missing), which fails the commit if another device wrote in between,
     and the round reads again (once). A copy it doesn't expect is applied,
     and what that comes to is written next; a document whose copy doesn't
     move the baseline (one this TaskMint can't read) is left for the page.
   - The cursor moves on only after one read of everything since it, with
     no pages, as the page's listener reads.
   - Each written document is applied back as its own echo, so the
     baseline moves on and nothing is left waiting.
   - Nothing goes over the network inside a backend command: each holds
     the data's one lock.
3. **A job runs it** (`TimerSync.kt`): an expedited WorkManager job that
   needs a connection, one chain of rounds at a time. Android 17 takes the
   network from an app in the background about 6 s after it leaves the
   screen, and a receiver gets none of its own; a job has it. Kotlin signs
   in with the refresh token WidgetSync already keeps (ADR 0005 decision 2)
   and passes an ID token over JNI (`Headless.sync`).
4. **Which button does what:**
   - On the phone's own figures the button acts at once, as before, and a
     round then only sends the change.
   - On another device's figures, while the phone syncs with an account,
     the round reads the cloud first, then acts; meanwhile the button says
     "Pausing…" (60 s at most). Once done, the figures and the
     notification are moved on as after a button's action here, and become
     the phone's own.
   - It's given up, with a notification that opens TaskMint for the
     action, when it can't be done within 45 s of the press, there's no
     connection at all, or the account is gone. A round that was late is
     never run: a pause would land well after the press.
   - Without an account, or with TaskMint in front (where the page syncs),
     the button opens TaskMint for another device's timer, as before.
5. **`Widgets.ahead` lasts until the cloud has the change**, not until
   TaskMint is opened: a synced round clears it and marks the kept figures
   current (`Widgets.confirm`), so published figures written before the
   change landed are still refused, and those after it taken.

## Consequences

- Two sync clients share one set of data files in a process when the page
  is alive in the background. Both go through the one backend; the
  preconditions and core's echo detection keep a write over a copy unseen
  from happening, and a doubled write writes the same bytes.
- The phone still doesn't publish widget figures (that's the page's,
  ADR 0005 decision 1). Other phones see the change once the device that
  started the timer hears of it and publishes again.
- The reminders for a timer resumed or started from a button wait for the
  page, as before (ADR 0006 decision 5).
- The round is covered like the rest of the shell (a fake Firestore in
  `headless/cloud/tests.rs`); the job and the buttons are Kotlin, with
  their rules in `TimerSyncRules.kt` under JUnit.
