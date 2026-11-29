package com.taskmint.android

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import app.tauri.notification.ACTION_INTENT_KEY
import app.tauri.notification.DEFAULT_PRESS_ACTION
import app.tauri.notification.NOTIFICATION_INTENT_KEY
import org.json.JSONException
import org.json.JSONObject

/**
 * The persistent notification about the next scheduled withdrawal, as the
 * page sets it (useWithdrawalReminder, through os.rs): from [showFromMs] it
 * counts down to [dueMs] ([upcomingTitle], [upcomingBody]); from [dueMs] it
 * says the withdrawal is ready ([readyTitle], [readyBody]).
 */
data class WithdrawalNotice(
  val id: Int,
  val showFromMs: Long,
  val dueMs: Long,
  val upcomingTitle: String,
  val upcomingBody: String,
  val readyTitle: String,
  val readyBody: String,
  val channel: String,
) {
  fun toJson(): String =
    JSONObject()
      .put("id", id)
      .put("showFromMs", showFromMs)
      .put("dueMs", dueMs)
      .put("upcomingTitle", upcomingTitle)
      .put("upcomingBody", upcomingBody)
      .put("readyTitle", readyTitle)
      .put("readyBody", readyBody)
      .put("channel", channel)
      .toString()

  companion object {
    fun fromJson(json: String): WithdrawalNotice? =
      try {
        val saved = JSONObject(json)
        WithdrawalNotice(
          saved.getInt("id"),
          saved.getLong("showFromMs"),
          saved.getLong("dueMs"),
          saved.getString("upcomingTitle"),
          saved.getString("upcomingBody"),
          saved.getString("readyTitle"),
          saved.getString("readyBody"),
          saved.getString("channel"),
        )
      } catch (e: JSONException) {
        null
      }
  }
}

/**
 * Keeps the withdrawal notice up (Settings → Notifications on a phone). It's
 * kept here with its two alarms, the moment it shows and the moment it's
 * ready, so it changes at its times with the app closed, and it's shown
 * again after a restart, an update or a force stop (which drop
 * notifications and alarms). It alerts when it first shows and when it turns
 * ready; a new amount changes it quietly. Swiped away, it stays gone until
 * the next phase.
 */
object WithdrawalNotices {
  private const val TAG = "TaskMintNotice"
  private const val STORE = "taskmint_withdrawal_notice"
  private const val NOTICE = "notice"
  /** What's showing: WithdrawalNoticePhase.key. */
  private const val SHOWN = "shown"
  /** What the user swiped away: WithdrawalNoticePhase.key. */
  private const val DISMISSED = "dismissed"

  const val DISMISSED_ACTION = "com.taskmint.android.WITHDRAWAL_NOTICE_DISMISSED"
  private const val ALARM_ACTION = "com.taskmint.android.WITHDRAWAL_NOTICE_ALARM"
  /** A tap's: not ACTION_MAIN, which the notification plugin takes the notification down for. */
  private const val PRESS = "com.taskmint.android.WITHDRAWAL_NOTICE"

  /** The leaf's tint, as the reminders have. */
  private val ICON_COLOR = Color.parseColor("#65D6A1")

  /** Keeps [notice] in place of any before it, sets its alarms, and shows what's due now. */
  fun set(context: Context, notice: WithdrawalNotice) {
    saved(context).edit().putString(NOTICE, notice.toJson()).apply()
    arm(context, notice)
    redraw(context)
  }

  /** Takes it down, with its alarms and what was kept. */
  fun clear(context: Context) {
    val notice = notice(context)
    saved(context).edit().clear().apply()
    val alarms = context.getSystemService(AlarmManager::class.java)
    alarms.cancel(alarm(context, "show"))
    alarms.cancel(alarm(context, "due"))
    if (notice != null) NotificationManagerCompat.from(context).cancel(notice.id)
  }

  /** Sets its alarms again and shows it as it should be now (after a restart, an update, a force stop). */
  fun restore(context: Context) {
    val notice = notice(context) ?: return
    arm(context, notice)
    redraw(context)
  }

  /** One of its alarms went off. */
  fun alarmed(context: Context) = redraw(context)

  /** The user swiped it away: it stays gone until its next phase. */
  fun dismissed(context: Context) {
    val notice = notice(context) ?: return
    val phase = WithdrawalNoticePhase.of(System.currentTimeMillis(), notice.showFromMs, notice.dueMs, null)
    saved(context).edit().putString(DISMISSED, WithdrawalNoticePhase.key(notice.dueMs, phase)).apply()
  }

  private fun saved(context: Context) = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)

  private fun notice(context: Context): WithdrawalNotice? =
    saved(context).getString(NOTICE, null)?.let(WithdrawalNotice::fromJson)

  /** Shows the phase due now: a new phase alerts, the same one changes quietly. */
  private fun redraw(context: Context) {
    val notice = notice(context) ?: return
    val store = saved(context)
    val dismissed = WithdrawalNoticePhase.phaseOf(store.getString(DISMISSED, null), notice.dueMs)
    val phase = WithdrawalNoticePhase.of(System.currentTimeMillis(), notice.showFromMs, notice.dueMs, dismissed)
    val notifications = NotificationManagerCompat.from(context)
    if (phase == NoticePhase.NONE) {
      notifications.cancel(notice.id)
      return
    }
    val key = WithdrawalNoticePhase.key(notice.dueMs, phase)
    val fresh = store.getString(SHOWN, null) != key
    // Taken down first, so the new phase alerts (only-alert-once quiets an update)
    if (fresh) notifications.cancel(notice.id)
    if (show(context, notice, phase, quiet = !fresh)) store.edit().putString(SHOWN, key).apply()
  }

  /** Its two alarms, for the moments still to come (one past is taken back). */
  private fun arm(context: Context, notice: WithdrawalNotice) {
    val now = System.currentTimeMillis()
    for ((which, atMs) in listOf("show" to notice.showFromMs, "due" to notice.dueMs)) {
      val alarms = context.getSystemService(AlarmManager::class.java)
      val pending = alarm(context, which)
      if (atMs <= now) {
        alarms.cancel(pending)
      } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarms.canScheduleExactAlarms()) {
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMs, pending)
      } else {
        alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMs, pending)
      }
    }
  }

  /** The alarm for the moment it shows or it's ready: one each, so setting it again replaces it. */
  private fun alarm(context: Context, which: String): PendingIntent =
    PendingIntent.getBroadcast(
      context,
      "withdrawal-notice:$which".hashCode(),
      Intent(context, WithdrawalNoticeAlarm::class.java).setAction("$ALARM_ACTION.$which"),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  /** A tap opens TaskMint with the notification's id, which says it's about Payouts (MainActivity.keepLaunch). */
  private fun press(context: Context, id: Int): PendingIntent =
    PendingIntent.getActivity(
      context,
      "withdrawal-notice:tap".hashCode(),
      Intent(context, MainActivity::class.java)
        .setAction(PRESS)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        .putExtra(NOTIFICATION_INTENT_KEY, id)
        .putExtra(ACTION_INTENT_KEY, DEFAULT_PRESS_ACTION),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  /** What swiping it away sends ([dismissed]). */
  private fun swiped(context: Context): PendingIntent =
    PendingIntent.getBroadcast(
      context,
      "withdrawal-notice:dismissed".hashCode(),
      Intent(context, WithdrawalNoticeAlarm::class.java).setAction(DISMISSED_ACTION),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  /**
   * Upcoming: the date and amount, the system counting down to the
   * withdrawal. Ready: that it's ready, since when. Ongoing either way, and
   * a tap leaves it up. Returns whether it was shown.
   */
  // Posting without permission (Android 13 and later) does nothing, and
  // areNotificationsEnabled says so first
  @SuppressLint("MissingPermission")
  private fun show(context: Context, notice: WithdrawalNotice, phase: NoticePhase, quiet: Boolean): Boolean {
    val notifications = NotificationManagerCompat.from(context)
    if (!notifications.areNotificationsEnabled()) {
      Log.i(TAG, "Notifications are off; the withdrawal notice isn't shown")
      return false
    }
    val ready = phase == NoticePhase.READY
    val body = if (ready) notice.readyBody else notice.upcomingBody
    val builder =
      NotificationCompat.Builder(context, notice.channel)
        .setSmallIcon(R.drawable.ic_stat_taskmint)
        .setColor(ICON_COLOR)
        .setContentTitle(if (ready) notice.readyTitle else notice.upcomingTitle)
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setCategory(NotificationCompat.CATEGORY_REMINDER)
        // Android 7, which has no channels: as the Reminders channel does
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setOngoing(true)
        .setAutoCancel(false)
        .setOnlyAlertOnce(true)
        .setSilent(quiet)
        .setContentIntent(press(context, notice.id))
        .setDeleteIntent(swiped(context))
        .setWhen(notice.dueMs)
        .setShowWhen(true)
    if (!quiet) builder.setDefaults(NotificationCompat.DEFAULT_ALL)
    // The system counts down to the withdrawal, so nothing has to run to keep it current
    if (!ready) builder.setUsesChronometer(true).setChronometerCountDown(true)
    notifications.notify(notice.id, builder.build())
    return true
  }
}

/** One of the withdrawal notice's alarms went off, or the user swiped it away. */
class WithdrawalNoticeAlarm : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val app = context.applicationContext
    if (intent.action == WithdrawalNotices.DISMISSED_ACTION) {
      WithdrawalNotices.dismissed(app)
    } else {
      WithdrawalNotices.alarmed(app)
    }
  }
}
