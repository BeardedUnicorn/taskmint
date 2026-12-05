package com.taskmint.android

import android.annotation.SuppressLint
import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import app.tauri.notification.ACTION_INTENT_KEY
import app.tauri.notification.DEFAULT_PRESS_ACTION
import app.tauri.notification.NOTIFICATION_INTENT_KEY
import java.time.Duration
import java.time.Instant
import kotlin.math.abs
import org.json.JSONException
import org.json.JSONObject

/**
 * The running timer's notification as the shell wants it (timer_notice.rs):
 * the task, and when the timer would have started had it never paused (it
 * runs) or nothing (it's paused). The time isn't shown: it tells one run
 * from the next.
 */
data class TimerNotice(
  val task: String,
  val countingFromMs: Long?,
) {
  val running: Boolean
    get() = countingFromMs != null

  /** Whether `other` shows the same: where a running one counts from may differ by a moment between devices. */
  fun sameAs(other: TimerNotice): Boolean =
    task == other.task &&
      running == other.running &&
      (countingFromMs == null || other.countingFromMs == null || abs(countingFromMs - other.countingFromMs) <= 2_000)

  fun toJson(): String =
    JSONObject()
      .put("task", task)
      .put("countingFromMs", countingFromMs ?: JSONObject.NULL)
      .toString()

  companion object {
    fun fromJson(json: String): TimerNotice? =
      try {
        val saved = JSONObject(json)
        TimerNotice(saved.getString("task"), saved.time("countingFromMs"))
      } catch (_: JSONException) {
        null
      }
  }
}

/**
 * The running timer's notification: the task being worked on, today's time
 * and the money earned today, and buttons to pause or resume, switch task,
 * or stop. It says what the day comes to, not how long the one timer has
 * run. The shell says which task and when (os.rs, through
 * [RemindersPlugin]); today's figures are the widgets' (Widgets), which the
 * page works out, and this draws them, which the notification plugin
 * couldn't do as Android 16 and 17 allow:
 *
 * - Before Android 17 today's time counts in the notification's header
 *   ("Today · 3:12:45") while a timer begun today runs, and the line under
 *   the task has the money ("~$45 earned today"); standing still, the time
 *   is in the line too.
 * - From Android 16 it asks to be a Live Update (the user can turn that off
 *   in the phone's settings for TaskMint): today's time then also counts in
 *   a chip in the status bar. Android 17 makes it one; Android 16's first
 *   release takes the request and shows the notification as before.
 * - Android 17 lays it out as figures (Notification.MetricStyle): Today, a
 *   clock ("3:12:45") the system counts each second, and Earned.
 *
 * Both figures keep up with TaskMint closed: the time counts on its own, and
 * the money is worked out from the running timer's rate each time it's
 * drawn. While the money grows, [TimerTicker] draws it each second the
 * screen is lit, to the cent ("~$45.37"), with this as its own notification
 * (a service that keeps running has to show one). Where Android won't let
 * the ticker start, or before Android 14, it's drawn as each dollar is
 * earned, in whole dollars (Widgets.scheduleRefresh). Paused, the money
 * keeps the cents it had got to (TimerTicker.toTheCent). Without figures
 * for today (none sent yet, or they're yesterday's) it has the task and
 * "Running" or "Paused".
 *
 * Swiped away, it stays gone until the timer changes (`dismissed`), and the
 * ticker stops with it. Gone for any other reason (Android takes a
 * service's notification down with its process), it's back at the next
 * draw.
 *
 * Pause, Resume and Stop act in the background, without opening TaskMint
 * (WidgetAction): on the phone's own timer at once, and on a timer another
 * device started once the phone has read the cloud (TimerSync, while the
 * phone syncs with an account: the button says "Pausing…" meanwhile).
 * Without an account they open TaskMint for another device's timer, as a
 * tap and Switch task always do: with the notification plugin's extras,
 * which say what was pressed (MainActivity.keepLaunch), as a reminder's tap
 * does. The intent has an action of its own: the plugin takes down the
 * notification of any ACTION_MAIN intent with those extras, and this one
 * stays up.
 *
 * With TaskMint closed, [WidgetSync] shows the timer another device started
 * (`setRemote`), from the figures that device published. The shell knows
 * nothing of that one, and says again what it shows only when its own timer
 * changes. So when the app comes forward over a notification that isn't the
 * shell's (`resumed`), what the shell last asked for goes back: its notice,
 * or none after a moment (`LET_SYNC_LAND_MS`), in which sync brings the
 * other device's timer in and the shell asks for it itself.
 */
object TimerNotices {
  /** The notification's id (timer_notice.rs TIMER_NOTICE_ID): the page knows the timer's by it. */
  const val ID = 4200

  private const val STORE = "taskmint_timer_notice"
  private const val NOTICE = "notice"
  /** What the shell last asked for (absent: none), and whether what's kept isn't that but a published one. */
  private const val SHELL = "shell"
  private const val REMOTE = "remote"
  /** The user swiped it away: it stays gone until the timer changes. */
  private const val DISMISSED = "dismissed"
  /** What a swipe sends (WidgetAction). */
  const val DISMISSED_ACTION = "com.taskmint.android.TIMER_NOTICE_DISMISSED"
  /** How long a notice from published figures outlives the shell's "none" as the app opens. */
  private const val LET_SYNC_LAND_MS = 5_000L
  /** Bumped by each change: a clear waiting for sync goes ahead only if nothing changed since. */
  @Volatile private var change = 0
  private const val PRESS = "com.taskmint.android.TIMER_NOTICE"

  /** The buttons, as timer_notice.rs knows them. */
  private const val PAUSE = "pause"
  private const val RESUME = "resume"
  private const val SWITCH = "switch"
  private const val STOP = "stop"

  /** The leaf's tint, as os.rs `routed` gives the plugin's notifications. */
  val ICON_COLOR = Color.parseColor("#65D6A1")

  /** The "Running timer" channel before Android 16, and from it (see [channel]). */
  private const val QUIET_CHANNEL = "timer"
  private const val LIVE_CHANNEL = "timer-live"

  /**
   * Makes the "Running timer" channel, which the phone's settings list
   * under TaskMint, and gives its id (Android 8 and later have channels).
   *
   * Before Android 16 it's a quiet one: low importance, so no sound or
   * pop-up, and the shade's silent section. A lock screen leaves silent
   * notifications out, though, a Live Update among them, so where the
   * notification asks to be one (Android 16 and later) its channel has the
   * default importance, with no sound or vibration of its own: as quiet, and
   * on the lock screen too. An app can't raise a channel's importance once
   * it's made, hence a second id; the quiet one an earlier TaskMint made
   * goes.
   */
  fun channel(context: Context): String {
    // Made once a process: the notification is drawn each second while its money ticks
    channelId?.let { return it }
    val live = Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA
    val notifications = NotificationManagerCompat.from(context)
    val importance =
      if (live) NotificationManagerCompat.IMPORTANCE_DEFAULT else NotificationManagerCompat.IMPORTANCE_LOW
    val channel =
      NotificationChannelCompat.Builder(if (live) LIVE_CHANNEL else QUIET_CHANNEL, importance)
        .setName(context.getString(R.string.timer_notice_channel))
        .setDescription(context.getString(R.string.timer_notice_channel_description))
        .setSound(null, null)
        .setVibrationEnabled(false)
        .build()
    notifications.createNotificationChannel(channel)
    if (live) notifications.deleteNotificationChannel(QUIET_CHANNEL)
    channelId = channel.id
    return channel.id
  }

  @Volatile private var channelId: String? = null

  /** The shell's: shows `notice`, in place of the one before, and keeps it to draw again when today's figures change. */
  fun set(context: Context, notice: TimerNotice) {
    change++
    saved(context).edit().putString(SHELL, notice.toJson()).putBoolean(REMOTE, false).apply()
    put(context, notice)
  }

  /**
   * The shell's: takes it down, as nothing runs or waits paused. One from
   * published figures stays a moment longer: the shell may not have the
   * other device's timer yet, and asks for it once it does.
   */
  fun clear(context: Context) {
    saved(context).edit().remove(SHELL).apply()
    if (saved(context).getBoolean(REMOTE, false)) clearUnlessChanged(context) else takeDown(context)
  }

  /**
   * From published figures, with TaskMint closed: shows `notice` (null:
   * takes it down) unless that's what is kept already, so one the user
   * swiped away stays gone until the timer changes.
   */
  fun setRemote(context: Context, notice: TimerNotice?) {
    val kept = saved(context).getString(NOTICE, null)?.let(TimerNotice::fromJson)
    if (notice == null) {
      if (kept != null) takeDown(context)
      return
    }
    if (kept != null && kept.sameAs(notice)) return
    change++
    saved(context).edit().putBoolean(REMOTE, true).apply()
    put(context, notice)
  }

  /**
   * The phone has started (RemindersRestore): the system dropped the
   * notification, and the timer it was up for still runs or waits paused.
   */
  @Synchronized
  fun restore(context: Context) {
    val notice = kept(context) ?: return
    saved(context).edit().remove(DISMISSED).apply()
    show(context, notice)
  }

  /** The app came forward: over a notice from published figures, what the shell last asked for goes back. */
  fun resumed(context: Context) {
    if (!saved(context).getBoolean(REMOTE, false)) return
    val shell = saved(context).getString(SHELL, null)?.let(TimerNotice::fromJson)
    if (shell != null) set(context, shell) else clearUnlessChanged(context)
  }

  // One at a time, these and `redraw` and `tick`: the ticker draws on the
  // main thread while the shell, a timer button and a check of the
  // published figures each come on their own, and a tick mustn't draw a
  // running timer over the "Paused" that just went up
  @Synchronized
  private fun put(context: Context, notice: TimerNotice) {
    saved(context).edit().putString(NOTICE, notice.toJson()).remove(DISMISSED).apply()
    show(context, notice)
    // Today's figures are a day's: at midnight (Widgets.redrawAll) they
    // go, or give way to the session's while its timer is still live; and
    // the ticker starts or stops with the timer (TimerTicker.sync)
    Widgets.scheduleRefresh(context)
  }

  @Synchronized
  private fun takeDown(context: Context) {
    change++
    saved(context).edit().remove(NOTICE).remove(DISMISSED).putBoolean(REMOTE, false).apply()
    // While the ticker holds it Android leaves it up: the ticker takes it
    // down as it stops (scheduleRefresh tells it)
    NotificationManagerCompat.from(context).cancel(ID)
    Widgets.scheduleRefresh(context)
  }

  private fun clearUnlessChanged(context: Context) {
    val app = context.applicationContext
    val asked = ++change
    Widgets.later(LET_SYNC_LAND_MS) { if (change == asked) takeDown(app) }
  }

  /** Whether it's up, showing today's figures, which change without the timer changing. */
  fun followsFigures(context: Context): Boolean = saved(context).contains(NOTICE)

  /**
   * Draws it again with today's figures as they are now: not one the user
   * swiped away, which stays gone until the timer changes.
   */
  @Synchronized
  fun redraw(context: Context) {
    val notice = kept(context) ?: return
    if (!saved(context).getBoolean(DISMISSED, false)) show(context, notice)
  }

  /** The user swiped it away (WidgetAction): it stays gone, and the ticker stops. */
  @Synchronized
  fun dismissed(context: Context) {
    if (kept(context) == null) return
    saved(context).edit().putBoolean(DISMISSED, true).apply()
    // A tick may have drawn it again since the swipe
    NotificationManagerCompat.from(context).cancel(ID)
    Widgets.scheduleRefresh(context)
  }

  /** Whether it's up for the user to see: kept, and not swiped away. */
  fun up(context: Context): Boolean = kept(context) != null && !saved(context).getBoolean(DISMISSED, false)

  /**
   * The notice while its money is worth drawing each second: it's up, over
   * a running timer whose money grows today (WidgetFigures.ticks).
   */
  private fun ticking(context: Context): TimerNotice? {
    if (!up(context) || !NotificationManagerCompat.from(context).areNotificationsEnabled()) return null
    val notice = kept(context)?.takeIf { it.running } ?: return null
    return notice.takeIf { WidgetFigures.ticks(Widgets.snapshot(context), Widgets.today()) }
  }

  /** Whether [TimerTicker] has anything to draw. */
  fun ticks(context: Context): Boolean = ticking(context) != null

  /**
   * The ticker's draw, each second: the notification with today's money as
   * it is now. False once there's nothing to tick for, and the ticker stops.
   */
  // areNotificationsEnabled says so first (`ticking`)
  @SuppressLint("MissingPermission")
  @Synchronized
  fun tick(context: Context): Boolean {
    val notice = ticking(context) ?: return false
    NotificationManagerCompat.from(context).notify(ID, build(context, notice))
    return true
  }

  /**
   * What the ticker shows as its own (a service that keeps running has to
   * have a notification, and this is it): the notice as it's kept, or, when
   * the timer went as the ticker started, a line that's gone again at once.
   */
  fun forTicker(context: Context): Notification =
    kept(context)?.let { build(context, it) }
      ?: NotificationCompat.Builder(context, channel(context))
        .setSmallIcon(R.drawable.ic_stat_taskmint)
        .setColor(ICON_COLOR)
        .setContentTitle(context.getString(R.string.timer_notice_channel))
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .build()

  private fun kept(context: Context): TimerNotice? = saved(context).getString(NOTICE, null)?.let(TimerNotice::fromJson)

  /** The part of the widgets' figures it shows: it's drawn again when this changes. */
  fun part(snapshot: JSONObject): String {
    val today = snapshot.optJSONObject("today")
    val timer = snapshot.optJSONObject("timer")
    return listOf(
      snapshot.opt("day"),
      // What its buttons do
      snapshot.opt(Widgets.OWN),
      today?.opt("money"),
      today?.opt("countingFromMs"),
      today?.opt("timeMs"),
      today?.opt("earning"),
      // What it shows once the timer has gone past midnight
      timer?.opt("day"),
      timer?.opt("session"),
    ).toString()
  }

  private fun saved(context: Context) = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)

  /** What a press opens TaskMint with: `action` is a button's, or the plugin's for a tap. */
  private fun press(context: Context, action: String): PendingIntent =
    PendingIntent.getActivity(
      context,
      // One per action: Android treats intents that differ only in their extras as one
      "timer:$action".hashCode(),
      Intent(context, MainActivity::class.java)
        .setAction(PRESS)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        .putExtra(NOTIFICATION_INTENT_KEY, ID)
        .putExtra(ACTION_INTENT_KEY, action),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  /** What swiping it away sends: it's kept that the user did (`dismissed`). */
  private fun swiped(context: Context): PendingIntent =
    PendingIntent.getBroadcast(
      context,
      "timer:dismissed".hashCode(),
      Intent(context, WidgetAction::class.java).setAction(DISMISSED_ACTION),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  /** Opens TaskMint for a button's `action` (WidgetAction, when it couldn't act here). */
  fun open(context: Context, action: String): PendingIntent = press(context, action)

  /**
   * The buttons, in order: each one's words and what pressing it does.
   * Pause, Resume and Stop act in the background while this is the phone's
   * own timer, or the phone syncs with an account (another device's timer
   * is read from the cloud first: TimerSync), and say what they're doing
   * meanwhile ("Pausing…"); Switch task opens TaskMint.
   */
  private fun buttons(context: Context, notice: TimerNotice): List<Pair<String, PendingIntent>> {
    val own = !saved(context).getBoolean(REMOTE, false) && Widgets.snapshot(context)?.optBoolean(Widgets.OWN) == true
    val here = own || WidgetSync.linked(context)
    val act = { action: String -> if (here) TimerButtons.pending(context, action) else press(context, action) }
    val pressing = TimerSync.pressing(context)
    val words = { action: String, label: Int, doing: Int -> context.getString(if (pressing == action) doing else label) }
    return listOf(
      if (notice.running) words(PAUSE, R.string.timer_notice_pause, R.string.timer_notice_pausing) to act(PAUSE)
      else words(RESUME, R.string.timer_notice_resume, R.string.timer_notice_resuming) to act(RESUME),
      context.getString(R.string.timer_notice_switch) to press(context, SWITCH),
      words(STOP, R.string.timer_notice_stop, R.string.timer_notice_stopping) to act(STOP),
    )
  }

  /**
   * Today's figures as the notification shows them: the time counting
   * (`countingFromMs`) or standing still (`stillMs`), and the money. They're
   * the session's (`session`) once its timer has gone past midnight.
   */
  private class Today(val countingFromMs: Long?, val stillMs: Long?, val money: String?, val session: Boolean)

  /**
   * Today's figures from the widgets', while those are today's, or the live
   * timer's session's once the timer has gone past midnight
   * (WidgetFigures.shown). The page says whether the time counts
   * (`countingFromMs`, with a running timer whose time they count) or
   * stands still (`timeMs`); the shell's word on the timer comes first, so
   * in the moment between a pause here and the page's next figures, the
   * time stops where it had counted to.
   */
  private fun today(context: Context, notice: TimerNotice): Today? {
    val shown =
      WidgetFigures.shown(Widgets.snapshot(context), Widgets.today())?.takeIf { it.kind != WidgetFigures.Kind.PAST }
        ?: return null
    val today = shown.figures
    val now = System.currentTimeMillis()
    return try {
      val countingFrom = today.time("countingFromMs")
      val still = if (countingFrom != null) (now - countingFrom).coerceAtLeast(0) else today.time("timeMs")
      Today(
        countingFromMs = countingFrom.takeIf { notice.running },
        stillMs = still.takeIf { countingFrom == null || !notice.running },
        money = WidgetFigures.todayMoney(today, notice.running, now, toTheCent = TimerTicker.toTheCent(notice.running)),
        session = shown.kind == WidgetFigures.Kind.SESSION,
      )
    } catch (_: JSONException) {
      // Figures it can't read (another TaskMint's): the task and "Running" alone
      null
    }
  }

  private fun status(context: Context, notice: TimerNotice): String =
    context.getString(if (notice.running) R.string.timer_notice_running else R.string.timer_notice_paused)

  /**
   * The line under the task, before Android 17: the money earned today, with
   * today's time when the header's clock doesn't count it, after "Paused"
   * for a paused timer (the session's, said so, past midnight). Just
   * "Running" or "Paused" without today's figures.
   */
  private fun line(context: Context, notice: TimerNotice, today: Today?): String {
    val money = today?.money
    val time = today?.stillMs?.let(WidgetFigures::timeInWords)
    val session = today?.session == true
    val figures =
      when {
        money != null && time != null ->
          context.getString(
            if (session) R.string.timer_notice_session_time_and_earned else R.string.timer_notice_time_and_earned,
            time,
            money,
          )
        money != null ->
          context.getString(if (session) R.string.timer_notice_earned_session else R.string.timer_notice_earned_today, money)
        time != null -> context.getString(if (session) R.string.widget_time_session else R.string.widget_time_today, time)
        else -> return status(context, notice)
      }
    return if (notice.running) figures else context.getString(R.string.timer_notice_paused_with, figures)
  }

  // Posting without permission (Android 13 and later) does nothing, and
  // areNotificationsEnabled says so first
  @SuppressLint("MissingPermission")
  private fun show(context: Context, notice: TimerNotice) {
    val notifications = NotificationManagerCompat.from(context)
    if (!notifications.areNotificationsEnabled()) return
    notifications.notify(ID, build(context, notice))
  }

  private fun build(context: Context, notice: TimerNotice): Notification {
    val today = today(context, notice)
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) liveUpdate(context, notice, today)
    else plain(context, notice, today)
  }

  /** Before Android 16: the task, today's time counting in the header while it does, the money, and the buttons. */
  private fun plain(context: Context, notice: TimerNotice, today: Today?): Notification {
    val builder =
      NotificationCompat.Builder(context, channel(context))
        .setSmallIcon(R.drawable.ic_stat_taskmint)
        .setColor(ICON_COLOR)
        .setContentTitle(notice.task)
        .setContentText(line(context, notice, today))
        .setCategory(NotificationCompat.CATEGORY_STOPWATCH)
        // Android 7, which has no channels: quiet, as the Running timer channel is
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setContentIntent(press(context, DEFAULT_PRESS_ACTION))
        .setDeleteIntent(swiped(context))
        // As the ticker's own, it's shown at once (Android holds a service's back ten seconds)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .setShowWhen(today?.countingFromMs != null)
    today?.countingFromMs?.let {
      builder.setSubText(timeLabel(context, today)).setWhen(it).setUsesChronometer(true)
    }
    for ((label, press) in buttons(context, notice)) builder.addAction(0, label, press)
    return builder.build()
  }

  /**
   * Android 16 and later: asks to be a Live Update, through the
   * notification's extras (Android 16's first release has no setter for it,
   * and doesn't promote it either). The chip in the status bar counts
   * today's time, or says the timer is paused.
   */
  @RequiresApi(Build.VERSION_CODES.BAKLAVA)
  private fun liveUpdate(context: Context, notice: TimerNotice, today: Today?): Notification {
    val figures = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.CINNAMON_BUN) figures(context, today) else null
    val builder =
      Notification.Builder(context, channel(context))
        .setSmallIcon(R.drawable.ic_stat_taskmint)
        .setColor(ICON_COLOR)
        .setContentTitle(notice.task)
        // The figures have today's time and money: the line just says how the timer is
        .setContentText(if (figures != null) status(context, notice) else line(context, notice, today))
        .setCategory(Notification.CATEGORY_STOPWATCH)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setContentIntent(press(context, DEFAULT_PRESS_ACTION))
        .setDeleteIntent(swiped(context))
        .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        .addExtras(Bundle().apply { putBoolean(Notification.EXTRA_REQUEST_PROMOTED_ONGOING, true) })
    if (!notice.running) builder.setShortCriticalText(context.getString(R.string.timer_notice_paused))
    for ((label, press) in buttons(context, notice)) {
      builder.addAction(Notification.Action.Builder(null as Icon?, label, press).build())
    }
    val countingFrom = today?.countingFromMs
    if (figures != null) {
      // Today's time is one of the figures: no clock beside the task as well
      builder.setStyle(figures).setShowWhen(false)
    } else if (countingFrom != null) {
      builder
        .setSubText(timeLabel(context, today))
        .setShowWhen(true)
        .setWhen(countingFrom)
        .setUsesChronometer(true)
    } else {
      builder.setShowWhen(false)
    }
    return builder.build()
  }

  /** What the time is: "Today", or "This session" once its timer has gone past midnight. */
  private fun timeLabel(context: Context, today: Today): String =
    context.getString(if (today.session) R.string.timer_notice_session else R.string.timer_notice_today)

  /**
   * Android 17's layout: today's time (the figure the status bar's chip
   * shows), counting or standing still, then the money earned today. The
   * time is a clock ("3:12:45"), which the system counts each second; in
   * words ("3h 12m") it would move once a minute. Null without figures for
   * today.
   */
  @RequiresApi(Build.VERSION_CODES.CINNAMON_BUN)
  private fun figures(context: Context, today: Today?): Notification.MetricStyle? {
    if (today == null) return null
    val clock = Notification.Metric.TimeDifference.FORMAT_CHRONOMETER
    val time =
      when {
        today.countingFromMs != null ->
          Notification.Metric.TimeDifference.forStopwatch(Instant.ofEpochMilli(today.countingFromMs), clock)
        today.stillMs != null ->
          Notification.Metric.TimeDifference.forPausedStopwatch(Duration.ofMillis(today.stillMs), clock)
        else -> null
      }
    if (time == null && today.money == null) return null
    val style = Notification.MetricStyle()
    if (time != null) {
      style.addMetric(Notification.Metric(time, timeLabel(context, today)))
      style.setCriticalMetric(0)
    }
    today.money?.let { money ->
      style.addMetric(
        Notification.Metric(Notification.Metric.FixedText(money), context.getString(R.string.timer_notice_earned))
      )
    }
    return style
  }
}
