package com.taskmint.android

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import kotlin.concurrent.thread
import org.json.JSONObject

/**
 * A timer button pressed on the Today widget (Start, Pause, Resume) or on
 * the running timer's notification (Pause, Resume, Stop): it acts here, in
 * the background, and TaskMint doesn't open.
 *
 * The action runs in TaskMint's own code, on the phone's data (Headless).
 * Then the phone shows it at once: the widgets' figures are moved on as the
 * page would have written them (WidgetFigures.afterAction: the timer, and
 * today's time and money counting or standing still), the notification is
 * set or taken down, and a timer that no longer runs loses the reminders
 * that were set for a running one.
 *
 * While the phone syncs with an account, the change goes to the cloud
 * soon after, in a job (TimerSync), so other devices hear of it within
 * seconds. Until the cloud has it, another device's published figures are
 * left alone (Widgets.ahead): this phone's are newer than anything there.
 * The reminders for a timer started here wait for TaskMint to be opened.
 *
 * Over another device's figures, of a timer the phone's data may not have
 * yet (they aren't the phone's own: TodayViews, TimerNotices), the job
 * reads the cloud first and then acts; and so for an action the phone's
 * data couldn't do. Without an account, or with TaskMint in front (where
 * the page syncs), the button opens TaskMint for those, as it always did.
 *
 * The notification also says here when the user swiped it away
 * (TimerNotices.dismissed).
 */
class WidgetAction : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    // The running timer's notification, swiped away: it stays gone until the timer changes
    if (intent.action == TimerNotices.DISMISSED_ACTION) {
      TimerNotices.dismissed(context.applicationContext)
      return
    }
    val action = intent.getStringExtra(Launch.ACTION) ?: return
    val app = context.applicationContext
    val pending = goAsync()
    thread {
      try {
        TimerButtons.press(app, action)
      } catch (e: Exception) {
        Log.w(TimerButtons.TAG, "Couldn't $action", e)
      } finally {
        pending.finish()
      }
    }
  }
}

object TimerButtons {
  const val TAG = "TaskMintButtons"
  private const val PRESS = "com.taskmint.android.TIMER_BUTTON"

  /** Pause and Resume (contract::launch), and the notification's Stop (timer_notice.rs STOP). */
  const val PAUSE = "pause"
  const val RESUME = "resume"
  const val STOP = "stop"

  /** Starts the task whose id follows (contract::launch START_TASK). */
  fun start(taskId: String) = "start-task:$taskId"

  /**
   * The reminders set for a running timer (contract.rs): the long run's, the
   * daily goal's four milestones (4130–4133) and the weekly goal's (4134–4137).
   */
  private val RUNNING_REMINDERS = listOf(4110) + (4130..4137)

  /** What a button does when pressed: `action`, here, without opening TaskMint. */
  fun pending(context: Context, action: String): PendingIntent =
    PendingIntent.getBroadcast(
      context,
      // One per action: Android treats intents that differ only in their extras as one
      "button:$action".hashCode(),
      Intent(context, WidgetAction::class.java).setAction(PRESS).putExtra(Launch.ACTION, action),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )

  /**
   * Does `action`, and shows what it came to: here on the phone's own
   * figures, or after reading the cloud (TimerSync) over another device's.
   * Reads and saves files: not on the main thread.
   */
  fun press(context: Context, action: String) {
    val snapshot = Widgets.snapshot(context)
    val linked = WidgetSync.linked(context)
    // In front, the page syncs, and is where another device's timer is acted on
    val inFront = WidgetSync.inFront()
    if (snapshot?.optBoolean(Widgets.OWN) == true) {
      val pressedAt = System.currentTimeMillis()
      val acted = here(context, action)
      if (acted != null) {
        show(context, acted, pressedAt)
        if (linked && !inFront) TimerSync.enqueue(context, null, null, pressedAt)
        return
      }
    }
    // A timer the phone's data may not have, or didn't after all: the cloud does
    if (linked && !inFront) {
      // A second press while the first is on its way does nothing more
      if (TimerSync.pressing(context) == action) return
      TimerSync.press(context, action, snapshot?.optJSONObject("timer")?.optString("task"))
      return
    }
    Log.w(TAG, "$action wasn't done here; opening TaskMint for it")
    openApp(context, action)
  }

  /**
   * Runs `action` on the phone's data: how the timer stands after it, or
   * null when it wasn't done (and nothing changed).
   */
  private fun here(context: Context, action: String): JSONObject? {
    // Ahead of the cloud from before the action runs. While TaskMint is
    // alive (in front under the notification shade, or just left) its page
    // hears of the action and sends its own figures, which says the phone
    // is no longer ahead (MainActivity.updateWidgets): that has to come
    // after this, or the widgets would refuse other devices' figures until
    // TaskMint was next opened
    val wasAhead = Widgets.ahead(context)
    Widgets.setAhead(context, true)
    val acted =
      runCatching { Headless.act(context.dataDir.absolutePath, action) }
        .onFailure { Log.w(TAG, "Couldn't run $action", it) }
        .getOrNull()
        ?.let { runCatching { JSONObject(it) }.getOrNull() }
    if (acted == null || !acted.optBoolean("done")) {
      Log.w(TAG, "$action wasn't done on the phone's data")
      // Nothing changed: no further ahead than before
      if (!wasAhead) Widgets.setAhead(context, false)
      return null
    }
    return acted
  }

  /**
   * Shows what an action pressed at `pressedAt` came to (Headless's reply:
   * the live timer), at once: the widgets' figures moved on as the page
   * would have written them, the notification set or taken down, and a
   * timer that no longer runs without the reminders set for a running one.
   */
  fun show(context: Context, acted: JSONObject, pressedAt: Long) {
    val now = System.currentTimeMillis()
    Widgets.moveOn(context) { figures ->
      // The page's own, sent since the press, have the action already
      if (figures.optLong("updatedAtMs") >= pressedAt) null
      else WidgetFigures.afterAction(figures, acted, now, Widgets.today())
    }

    val timer = acted.optJSONObject("timer")
    val countingFrom = timer?.time("countingFromMs")
    if (WidgetSync.timerNoticeWanted(context)) {
      if (timer != null) TimerNotices.set(context, TimerNotice(timer.getString("task"), countingFrom))
      else TimerNotices.clear(context)
    }
    if (countingFrom == null) for (id in RUNNING_REMINDERS) Reminders.cancel(context, id)
  }

  /**
   * The action couldn't be done here, and the phone can't sync it itself
   * (no account), or TaskMint is in front: TaskMint opens for it, as the
   * button did before. The figures are no longer taken for the phone's own,
   * so the buttons drawn from now on open TaskMint themselves, unless the
   * phone syncs (Android may not let a receiver open it).
   */
  private fun openApp(context: Context, action: String) {
    Widgets.snapshot(context)?.let { Widgets.save(context, it.toString(), own = false) }
    runCatching {
      if (action == STOP) TimerNotices.open(context, action).send() else context.startActivity(Launch.intent(context, action))
    }.onFailure { Log.w(TAG, "Couldn't open TaskMint for $action", it) }
  }
}
