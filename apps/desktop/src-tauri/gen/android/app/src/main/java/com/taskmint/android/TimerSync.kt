package com.taskmint.android

import android.annotation.SuppressLint
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import java.util.concurrent.TimeUnit
import org.json.JSONObject

/**
 * A timer button's change, synced with the cloud by the phone itself with
 * TaskMint closed (docs/adr/0008-timer-buttons-sync.md). The round is
 * Rust's (headless/cloud.rs: read the cloud, act, write); this runs it in
 * a job, which has the network a receiver in the background doesn't
 * (Android 17 takes it away a few seconds after TaskMint leaves the
 * screen), signed in as the account the page linked the phone to
 * (WidgetSync).
 *
 * - After a button acted here (the figures were the phone's own), the round
 *   only sends: other devices see the change within seconds, not once
 *   TaskMint is next opened.
 * - Over another device's timer, which the phone's data may not have, the
 *   round reads the cloud first, then acts (`press`). Meanwhile the button
 *   says what it's doing ("Pausing…"); then the widgets and the
 *   notification show what it came to, as after a button's action here. If
 *   it can't be done soon after the press (TimerSyncRules), a notification
 *   says so, and opens TaskMint for it.
 * - With TaskMint in front the page syncs, and does what was pressed.
 *
 * One round at a time, in the order asked (one chain of work).
 */
object TimerSync {
  const val TAG = "TaskMintTimerSync"
  private const val WORK = "timer-sync"
  private const val PREFS = "TaskMintTimerSync"
  private const val PRESSING = "pressing"
  /** The round's input (TimerSyncWorker). */
  const val ACTION = "action"
  const val TASK = "task"
  const val PRESSED_AT = "pressedAt"
  const val WAS_AHEAD = "wasAhead"

  /** The notification that a press couldn't be done. */
  private const val FAILED_ID = 4201
  /** What an Android before 12 shows while the round runs (a job asked for at once is a foreground service there). */
  private const val WORKING_ID = 4202

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /**
   * A round soon, once there's a connection: it reads the cloud and does
   * `action` first when there's one (with the task the button showed, for
   * the notification if it can't), then sends this phone's changes.
   * `wasAhead`: whether the phone was ahead of the cloud before the press.
   */
  fun enqueue(context: Context, action: String?, task: String?, pressedAt: Long, wasAhead: Boolean = true) {
    val request =
      OneTimeWorkRequestBuilder<TimerSyncWorker>()
        .setInputData(workDataOf(ACTION to action.orEmpty(), TASK to task.orEmpty(), PRESSED_AT to pressedAt, WAS_AHEAD to wasAhead))
        .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .setBackoffCriteria(BackoffPolicy.LINEAR, 10, TimeUnit.SECONDS)
        .build()
    WorkManager.getInstance(context).enqueueUniqueWork(WORK, ExistingWorkPolicy.APPEND_OR_REPLACE, request)
  }

  /**
   * A timer button over a timer the phone's data may not have: the round
   * reads the cloud, then does `action`. Until then the published figures
   * (from before it) are left alone, and the button says what it's doing.
   * With no connection at all it's given up at once.
   */
  fun press(context: Context, action: String, task: String?) {
    val now = System.currentTimeMillis()
    if (!connected(context)) {
      Log.w(TAG, "No connection for $action")
      failed(context, action, task)
      return
    }
    val wasAhead = Widgets.ahead(context)
    Widgets.setAhead(context, true)
    prefs(context).edit().putString(PRESSING, TimerSyncRules.mark(action, now)).apply()
    Widgets.drawTimer(context)
    enqueue(context, action, task, now, wasAhead)
  }

  /** The action a press is doing in the background, while it's on its way. */
  fun pressing(context: Context): String? =
    TimerSyncRules.pressing(prefs(context).getString(PRESSING, null), System.currentTimeMillis())

  private fun donePressing(context: Context) {
    prefs(context).edit().remove(PRESSING).apply()
    Widgets.drawTimer(context)
  }

  /** The round, on the job's thread: what the job does next. */
  fun run(context: Context, action: String?, task: String?, pressedAt: Long, wasAhead: Boolean, attempt: Int): AfterRound {
    if (WidgetSync.inFront()) {
      // The page syncs; and it's what does a press there, as it always has
      if (action != null) {
        donePressing(context)
        if (!wasAhead) Widgets.setAhead(context, false)
        runCatching { context.startActivity(Launch.intent(context, action)) }
          .onFailure { Log.w(TAG, "Couldn't hand $action to TaskMint", it) }
      }
      return AfterRound.DONE
    }
    // Too late to do it now: it would land well after the press
    if (action != null && !TimerSyncRules.inTime(pressedAt, System.currentTimeMillis())) return giveUp(context, action, task, wasAhead)

    val signedIn = runCatching { WidgetSync.signedIn(context) }.onFailure { Log.w(TAG, "Couldn't sign in", it) }
    val reply =
      signedIn.getOrNull()?.let { (link, idToken) ->
        runCatching { Headless.sync(context.dataDir.absolutePath, link, idToken, action.orEmpty()) }
          .onFailure { Log.w(TAG, "Couldn't sync", it) }
          .getOrNull()
          ?.let { runCatching { JSONObject(it) }.getOrNull() }
      }
    val reason =
      when {
        // No token: the exchange didn't get through
        signedIn.isFailure -> null
        signedIn.getOrNull() == null -> "notLinked"
        reply == null -> "failed"
        reply.isNull("reason") -> null
        else -> reply.getString("reason")
      }
    val acted = reply?.optJSONObject("acted")
    val synced = reply?.optBoolean("synced") == true
    Log.i(TAG, "${action ?: "Sending"}: acted ${acted != null}, synced $synced, ${reason ?: "no reason"}")

    if (acted != null) {
      // As after a button's action here
      TimerButtons.show(context, acted, pressedAt)
      donePressing(context)
    }
    if (synced) {
      // The cloud has all of it: published figures from now on are newer, and taken
      Widgets.confirm(context)
      Widgets.setAhead(context, false)
    }
    val next = TimerSyncRules.after(action != null, acted != null, synced, reason, pressedAt, System.currentTimeMillis(), attempt)
    // Only a round with an action gives up
    if (next == AfterRound.GIVE_UP && action != null) return giveUp(context, action, task, wasAhead)
    if (next == AfterRound.SEND_LATER) enqueue(context, null, null, pressedAt)
    return next
  }

  private fun giveUp(context: Context, action: String, task: String?, wasAhead: Boolean): AfterRound {
    donePressing(context)
    if (!wasAhead) Widgets.setAhead(context, false)
    failed(context, action, task)
    return AfterRound.GIVE_UP
  }

  /** Whether the phone has a connection to the internet now. */
  private fun connected(context: Context): Boolean {
    val connectivity = context.getSystemService(ConnectivityManager::class.java) ?: return true
    val network = connectivity.activeNetwork ?: return false
    return connectivity.getNetworkCapabilities(network)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
  }

  /**
   * Says a press couldn't be done; tapped, TaskMint opens for it, as the
   * button did before it synced itself.
   */
  // Posting without permission (Android 13 and later) does nothing, and
  // areNotificationsEnabled says so first
  @SuppressLint("MissingPermission")
  private fun failed(context: Context, action: String, task: String?) {
    val notifications = NotificationManagerCompat.from(context)
    if (!notifications.areNotificationsEnabled()) return
    val what = task?.takeIf { it.isNotEmpty() } ?: context.getString(R.string.timer_sync_the_timer)
    val title =
      when (action) {
        TimerButtons.PAUSE -> R.string.timer_sync_failed_pause
        TimerButtons.RESUME -> R.string.timer_sync_failed_resume
        else -> R.string.timer_sync_failed_stop
      }
    val notification =
      NotificationCompat.Builder(context, TimerNotices.channel(context))
        .setSmallIcon(R.drawable.ic_stat_taskmint)
        .setColor(TimerNotices.ICON_COLOR)
        .setContentTitle(context.getString(title, what))
        .setContentText(context.getString(R.string.timer_sync_failed_text))
        .setContentIntent(Launch.pending(context, action))
        .setAutoCancel(true)
        .build()
    notifications.notify(FAILED_ID, notification)
  }

  /** What an Android before 12 shows while a round runs. */
  fun working(context: Context): ForegroundInfo =
    ForegroundInfo(
      WORKING_ID,
      NotificationCompat.Builder(context, TimerNotices.channel(context))
        .setSmallIcon(R.drawable.ic_stat_taskmint)
        .setColor(TimerNotices.ICON_COLOR)
        .setContentTitle(context.getString(R.string.timer_sync_working))
        .setOngoing(true)
        .setSilent(true)
        .build(),
    )
}

/** One round (TimerSync), on WorkManager's thread. */
class TimerSyncWorker(context: Context, parameters: WorkerParameters) : Worker(context, parameters) {
  override fun doWork(): Result {
    val action = inputData.getString(TimerSync.ACTION).orEmpty().ifEmpty { null }
    val task = inputData.getString(TimerSync.TASK)
    val pressedAt = inputData.getLong(TimerSync.PRESSED_AT, 0)
    val wasAhead = inputData.getBoolean(TimerSync.WAS_AHEAD, true)
    return when (TimerSync.run(applicationContext, action, task, pressedAt, wasAhead, runAttemptCount)) {
      AfterRound.AGAIN -> Result.retry()
      else -> Result.success()
    }
  }

  override fun getForegroundInfo(): ForegroundInfo = TimerSync.working(applicationContext)
}
