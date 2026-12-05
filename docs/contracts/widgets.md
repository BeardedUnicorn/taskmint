# The published widgets (contract, schema 2)

What TaskMint publishes so its Android app can show the home-screen widgets
and the running-timer notification while it's closed: the figures another
device (the desktop, the web app, another phone) last worked out. It's built
by `packages/client/src/widgets/publishedWidgets.ts`, published by cloud sync
the way the payout forecast is ([ADR 0003](../adr/0003-payout-forecast.md),
decisions 4 and 8), and read by the phone's
`WidgetSync.kt` over Firestore's REST API.

## Where

`users/{uid}/published/widgets` in Firestore, readable by the signed-in owner
only:

| Field | |
|---|---|
| `schema` | The snapshot's version (int), `2` now. A reader refuses any other. |
| `json` | The figures below, as a JSON string |
| `hash` | FNV-1a 64 of `json`'s UTF-8 bytes, in hex |
| `deviceId` | The TaskMint device that wrote it |
| `appVersion` | That TaskMint's version |
| `epoch` | The account's TaskMint epoch |
| `updatedAt` | The server's time of writing: the snapshot's time |

Missing means no TaskMint device has published yet. It's deleted with
TaskMint's cloud data.

## The figures

`WidgetSnapshot` (`packages/client/src/backend/types.ts`) without
`updatedAtMs`, plus:

| Field | |
|---|---|
| `zone` | The IANA time zone of the device that wrote it (its `day` is that zone's) |

The text is ready to show, formatted by the device that wrote it. It carries
the live timer's task name; nothing else typed.

## When it's written

Whenever a linked device's figures change, 5 seconds later, if the cloud's
copy differs. While a timer runs the money and time grow every minute, which
a reader doesn't need: it counts today's time from `today.countingFromMs`
and works today's money out from `today.earning` (`baseCents + perHourCents
× (now − fromMs) / an hour`, the running timer's rate from where its time
counts). So then it's written when the timer, the day or the next withdrawal
(`payouts.label`, `amount`, `status`) changes and otherwise at most every 15
minutes. `timer` names the task and says whether
it runs (`countingFromMs`) or waits paused; how long the one timer has run
isn't shown anywhere.

A reader may draw those two figures as often as it likes. The Android phone
draws them each second while a timer earns (today's time as a clock, the
money to the cent; [ADR 0007](../adr/0007-timer-ticker-service.md)), from
this same document: a figure that moves each second is never written into
it.

## What a phone's own buttons need

The Today widget's and the notification's timer buttons act on the phone,
with TaskMint closed ([ADR 0006](../adr/0006-background-timer-buttons.md)),
and the phone then moves its own copy of the figures on. For that the
snapshot says:

- `start`: `{taskId, task, perHourCents}`, the task used most recently of
  those not archived: what Start begins. `null` before any has been used.
- `timer.perHourCents`, `start.perHourCents`: what today's money grows by an
  hour while that task's timer runs; `null` when it doesn't grow with it (no
  rate, or the task's work-log import for the day covers the timer: it began
  before the site's reported time ends).
- `today.moneyCents`: today's money in cents while it stands still; `null`
  while it grows (`today.earning` has it then).

A reader that didn't write the figures ignores them: over another device's
figures the phone's buttons open TaskMint. The exception is figures whose
`timer` is the one the phone's own figures had (the same `task`, running or
paused alike, `countingFromMs` within two seconds; or `null` in both): the
phone's data has that timer, and its buttons go on acting there.

## Past midnight: the session's figures

A timer's whole time belongs to the day it began, so once a timer runs past
midnight today's figures are the new day's and leave it out. For that the
snapshot names the live timer's day and carries its session's figures,
whatever the time (a reader with TaskMint closed switches at its own
midnight, with no new snapshot):

- `timer.day`: the local day (YYYY-MM-DD) the live timer began, in `zone`.
- `timer.session`: its session's time and money, as Home's "This session"
  has them, in the shape of today's (`money`, `time`, `countingFromMs`,
  `timeMs`, `earning`, `moneyCents`), plus `perHourCents`: what the session
  grows by an hour while the timer runs, at its rate (`null`: no rate). Its
  money is tracked time's, marked as an estimate. While the timer runs it
  counts as today's does: `countingFromMs` is where the session's time would
  have started, and `earning.fromMs` where the timer's counts from.

Once `timer.day` is before the reader's today (whichever day the snapshot is
for), the reader shows `timer.session` in today's place, named "This
session", counting on while the timer runs, and without the daily goal
(today's). A phone's own buttons move it as they move today's: the shell
says the session's time and money after the action. When the timer stops,
today's figures are back. A snapshot without them (an older TaskMint's)
shows today's.

## What moves with the clock

The text is as of the writing, and a phone shows it for hours. `payouts`
says how its figures move meanwhile, for the reader to follow on its own
clock. Each time is the end of a release's minute; an estimate's cents are
whole dollars.

- `payouts.releases[].parts`: `[{atMs, cents, estimated}]`, the day's
  releases. A part is gone once `now >= atMs`, and the day with its last;
  what's left of a day is its parts' sum. Until a withdrawal is recorded
  (`hint` is set) the first day left is the big figure. A day with `held`
  true is all released before the next withdrawal opens: its money is in
  `amount` already, and the reader says so ("Wed, Nov 18 (held)").
- `payouts.growth`: `{cents, estimated, steps: [{atMs, cents, estimated}]}`,
  `null` with no withdrawal recorded. `cents` is `amount`; the next
  withdrawal takes each step too once `now >= atMs` (all are after it opens),
  up to twelve of them.
- `payouts.opensAtMs`: "Ready to withdraw" from then. The agenda's `opens`
  badge goes then too, and the row of the reader's today says "Open now".

The days move as well, on the reader's clock:

- `day` is the writer's today. Once it isn't the reader's, Today's figures
  are named for their day ("Yesterday"), and stand still: a running timer's
  clock and money stop where they were when written. (A live timer begun
  before the reader's today shows its session's instead: above.)
- `week.days[].isToday` and the agenda rows' `isToday` are the writer's too.
  The reader finds the week's first day from `day` and the marked day, puts
  today where its own clock says, and names the week "Last week" (then "Week
  of Nov 8") once it has ended. The agenda opens at the last week header
  dated on or before the reader's today; a `releaseAhead` badge on a day
  that has passed is a `release`.
- `zone` (the published copy's) is the zone the writer's days are in. A
  reader refuses figures for an earlier day than the ones it has, which a
  device publishes as it wakes, unless that day was the writer's today in
  `zone` when they were written.

A snapshot without `parts` or `growth` (an older TaskMint's) is shown as
written.

## The goals

- `today.goalPercent`: today's progress toward the daily goal, in whole
  percents (it can pass 100); `null` with no daily goal.
- `today.week.goalPercent` and `week.goalPercent`: this week's (Sunday to
  Saturday) toward the weekly goal, the same figure in both, so the Today
  widget and the This week chart each redraw on their own part; `null` with
  no weekly goal. A snapshot without them (an older TaskMint's) shows no
  weekly goal.
- `week.goalLevel`: where the daily goal's line crosses the This week chart.

Like the money, they're as of the writing: a running timer moves them only
when the figures are written again.

## Who's told

A Cloud Function (`apps/functions`, [ADR 0005](../adr/0005-widget-push.md))
sends each of the account's phones, other than the one that wrote, an empty
push message on every write. A phone reads the document then, and at its own
check every quarter of an hour.

## Reading it

A reader takes it only when all of these hold, and otherwise keeps what it
has:

- `schema` is the version it reads (`2`);
- `epoch` is the epoch its device is linked to;
- `deviceId` isn't its own;
- `updatedAt` is later than its snapshot's time, and `day` isn't earlier than
  its snapshot's;
- its own app isn't open (the open app's figures are newer).
