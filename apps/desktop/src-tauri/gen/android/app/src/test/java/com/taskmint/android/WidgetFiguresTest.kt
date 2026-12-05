package com.taskmint.android

import java.util.TimeZone
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What the widgets work out from the snapshot and the clock (WidgetFigures).
 * The snapshots here are written as the page writes them
 * (packages/client/src/widgets, docs/contracts/widgets.md).
 */
class WidgetFiguresTest {
  private val hour = 3_600_000L
  private val minute = 60_000L
  /** 2026-11-18 12:00 UTC, a Wednesday. */
  private val noon = 1_795_003_200_000L

  private fun json(text: String) = JSONObject(text.trimIndent())

  // ----- Money and time -----

  @Test
  fun money_is_whole_dollars_with_a_mark_for_an_estimate() {
    assertEquals("$1,235", WidgetFigures.money(123_450.0, false))
    assertEquals("~$45", WidgetFigures.money(4_549.0, true))
    assertEquals("$0", WidgetFigures.money(0.0, false))
  }

  @Test
  fun a_time_is_written_as_the_page_writes_it() {
    assertEquals("0m", WidgetFigures.timeInWords(-5))
    assertEquals("12m", WidgetFigures.timeInWords(12 * minute + 59_000))
    assertEquals("3h 12m", WidgetFigures.timeInWords(3 * hour + 12 * minute))
    assertEquals("1h 0m", WidgetFigures.timeInWords(hour))
  }

  private fun today(earning: String?) =
    json("""{ "money": "~$40", "earning": ${earning ?: "null"} }""")

  @Test
  fun todays_money_grows_at_the_running_timers_rate() {
    val today = today("""{ "baseCents": 4000, "perHourCents": 6000, "fromMs": $noon }""")
    assertEquals(4_000.0, WidgetFigures.earningCents(today, noon)!!, 0.001)
    assertEquals(7_000.0, WidgetFigures.earningCents(today, noon + hour / 2)!!, 0.001)
    // A clock set back doesn't take money away
    assertEquals(4_000.0, WidgetFigures.earningCents(today, noon - hour)!!, 0.001)
    assertEquals("~$70", WidgetFigures.todayMoney(today, running = true, now = noon + hour / 2))
  }

  @Test
  fun todays_money_stands_as_written_without_a_running_timer() {
    val growing = today("""{ "baseCents": 4000, "perHourCents": 6000, "fromMs": $noon }""")
    assertEquals("~$40", WidgetFigures.todayMoney(growing, running = false, now = noon + hour))
    assertEquals("~$40", WidgetFigures.todayMoney(today(null), running = true, now = noon + hour))
    assertNull(WidgetFigures.earningCents(today(null), noon))
    assertNull(WidgetFigures.todayMoney(json("""{ "money": null }"""), running = false, now = noon))
  }

  private fun running(day: String, perHour: Int, timer: String = """{ "task": "Writing", "countingFromMs": $noon }""") =
    json(
      """
      { "day": "$day", "timer": $timer,
        "today": { "earning": { "baseCents": 4000, "perHourCents": $perHour, "fromMs": $noon } } }
      """
    )

  @Test
  fun the_next_dollar_comes_when_the_money_rounds_up() {
    // $40.00 at $60 an hour: $40.50 (which shows as $41) is half a minute off,
    // and the money is drawn at most once a minute
    assertEquals(noon + minute, WidgetFigures.nextDollarAt(running("2026-11-18", 6_000), noon, "2026-11-18"))
    // At $6 an hour it's five minutes off, and a second for the rounding
    assertEquals(noon + 5 * minute + 1_000, WidgetFigures.nextDollarAt(running("2026-11-18", 600), noon, "2026-11-18"))
  }

  @Test
  fun no_dollar_is_coming_when_the_money_stands_still() {
    val day = "2026-11-18"
    assertNull(WidgetFigures.nextDollarAt(running("2026-11-17", 6_000), noon, day))
    assertNull(WidgetFigures.nextDollarAt(running(day, 0), noon, day))
    assertNull(WidgetFigures.nextDollarAt(running(day, 6_000, "null"), noon, day))
    assertNull(
      WidgetFigures.nextDollarAt(running(day, 6_000, """{ "task": "Writing", "countingFromMs": null }"""), noon, day)
    )
    assertNull(WidgetFigures.nextDollarAt(json("""{ "day": "$day", "timer": { "countingFromMs": 1 } }"""), noon, day))
    assertNull(
      WidgetFigures.nextDollarAt(
        json("""{ "day": "$day", "timer": { "countingFromMs": 1 }, "today": { "earning": null } }"""),
        noon,
        day
      )
    )
  }

  @Test
  fun money_to_the_cent_never_shows_a_cent_not_yet_earned() {
    assertEquals("~$45.37", WidgetFigures.moneyToTheCent(4_537.99, true))
    assertEquals("$1,234.50", WidgetFigures.moneyToTheCent(123_450.0, false))
    assertEquals("~$0.00", WidgetFigures.moneyToTheCent(0.4, true))
    assertEquals("~$0.00", WidgetFigures.moneyToTheCent(-3.0, true))
  }

  @Test
  fun todays_money_has_its_cents_while_its_drawn_each_second() {
    val today = today("""{ "baseCents": 4000, "perHourCents": 6000, "fromMs": $noon }""")
    // $60 an hour is a cent every 600 ms
    assertEquals("~$40.00", WidgetFigures.todayMoney(today, running = true, now = noon + 599, toTheCent = true))
    assertEquals("~$40.01", WidgetFigures.todayMoney(today, running = true, now = noon + 600, toTheCent = true))
    assertEquals("~$70.00", WidgetFigures.todayMoney(today, running = true, now = noon + hour / 2, toTheCent = true))
    // Standing still without its cents (an older TaskMint's figures), it's as the page wrote it
    assertEquals("~$40", WidgetFigures.todayMoney(today, running = false, now = noon + hour, toTheCent = true))
    assertEquals("~$40", WidgetFigures.todayMoney(today(null), running = true, now = noon + hour, toTheCent = true))
  }

  @Test
  fun a_pause_leaves_the_cents_the_money_had_got_to() {
    // $1.70 rounds to "~$2": beside "~$1.69" a second ago it would read as a jump
    val paused = json("""{ "money": "~$2", "moneyCents": 170, "earning": null }""")
    assertEquals("~$1.70", WidgetFigures.todayMoney(paused, running = false, now = noon, toTheCent = true))
    assertEquals("~$2", WidgetFigures.todayMoney(paused, running = false, now = noon))
    // Money that isn't an estimate has no mark
    val paid = json("""{ "money": "$12", "moneyCents": 1234, "earning": null }""")
    assertEquals("$12.34", WidgetFigures.todayMoney(paid, running = false, now = noon, toTheCent = true))
    // A timer that runs with no way its money grows (no rate, or begun yesterday) has what stands
    assertEquals("~$1.70", WidgetFigures.todayMoney(paused, running = true, now = noon + hour, toTheCent = true))
    assertNull(WidgetFigures.todayMoney(json("""{ "money": null, "moneyCents": null }"""), running = false, now = noon, toTheCent = true))
  }

  @Test
  fun the_money_ticks_only_while_a_timer_begun_today_earns() {
    val day = "2026-11-18"
    assertTrue(WidgetFigures.ticks(running(day, 6_000), day))
    assertFalse(WidgetFigures.ticks(null, day))
    // Yesterday's figures stand as they were written
    assertFalse(WidgetFigures.ticks(running("2026-11-17", 6_000), day))
    assertFalse(WidgetFigures.ticks(running(day, 0), day))
    assertFalse(WidgetFigures.ticks(running(day, 6_000, "null"), day))
    assertFalse(WidgetFigures.ticks(running(day, 6_000, """{ "task": "Writing", "countingFromMs": null }"""), day))
    assertFalse(WidgetFigures.ticks(json("""{ "day": "$day", "timer": { "countingFromMs": 1 } }"""), day))
    // A timer begun yesterday, or on a task with no rate: the page says no way the money grows
    assertFalse(
      WidgetFigures.ticks(json("""{ "day": "$day", "timer": { "countingFromMs": 1 }, "today": { "earning": null } }"""), day)
    )
  }

  @Test
  fun a_ticking_figure_is_drawn_as_todays_clock_turns_to_its_next_second() {
    val counting =
      json("""{ "today": { "countingFromMs": ${noon + 250}, "earning": { "baseCents": 0, "perHourCents": 1, "fromMs": $noon } } }""")
    assertEquals(noon + 250, WidgetFigures.tickFrom(counting, "2026-11-18"))
    // Without today's clock, the running timer's own start
    val earning = json("""{ "today": { "countingFromMs": null, "earning": { "baseCents": 0, "perHourCents": 1, "fromMs": $noon } } }""")
    assertEquals(noon, WidgetFigures.tickFrom(earning, "2026-11-18"))
    assertNull(WidgetFigures.tickFrom(json("""{ "today": { "countingFromMs": null, "earning": null } }"""), "2026-11-18"))
    assertNull(WidgetFigures.tickFrom(json("""{ "day": "2026-11-18" }"""), "2026-11-18"))

    assertEquals(noon + 1_250, WidgetFigures.nextTickAt(noon + 250, noon + 300))
    assertEquals(noon + 1_250, WidgetFigures.nextTickAt(noon + 250, noon + 1_249))
    // On the second: the one after
    assertEquals(noon + 2_250, WidgetFigures.nextTickAt(noon + 250, noon + 1_250))
    // A clock set back to before the count began still comes to a whole second of it
    assertEquals(noon + 250, WidgetFigures.nextTickAt(noon + 250, noon - 100))
  }

  // ----- Days -----

  @Test
  fun a_day_is_the_zones_own() {
    assertEquals("2026-11-18", WidgetFigures.dayAt(noon, TimeZone.getTimeZone("UTC")))
    // Late evening in New York is already tomorrow in UTC
    val lateEvening = noon + 15 * hour
    assertEquals("2026-11-19", WidgetFigures.dayAt(lateEvening, TimeZone.getTimeZone("UTC")))
    assertEquals("2026-11-18", WidgetFigures.dayAt(lateEvening, TimeZone.getTimeZone("America/New_York")))
  }

  @Test
  fun days_are_counted_across_months_and_clock_changes() {
    assertEquals(0, WidgetFigures.daysBetween("2026-11-18", "2026-11-18"))
    assertEquals(13, WidgetFigures.daysBetween("2026-11-18", "2026-12-01"))
    assertEquals(-3, WidgetFigures.daysBetween("2026-11-18", "2026-11-15"))
    // The clocks go back on November 1: still seven days
    assertEquals(7, WidgetFigures.daysBetween("2026-10-28", "2026-11-04"))
    assertNull(WidgetFigures.daysBetween("2026-11-18", "soon"))
    assertNull(WidgetFigures.daysBetween("", "2026-11-18"))
    assertEquals("2026-11-15", WidgetFigures.shiftDay("2026-11-18", -3))
    assertEquals("2026-12-01", WidgetFigures.shiftDay("2026-11-30", 1))
    assertNull(WidgetFigures.shiftDay("2026-13-40", 1))
  }

  // ----- This week -----

  /** A week whose `marked` day (0 = Sunday) the page called today. */
  private fun week(marked: Int?) =
    JSONArray((0 until 7).map { JSONObject().put("isToday", it == marked) })

  @Test
  fun the_week_keeps_the_pages_today_on_the_snapshots_day() {
    // Wednesday the 18th: the week began on Sunday the 15th
    val now = WidgetFigures.weekNow("2026-11-18", week(3), "2026-11-18")
    assertEquals(3, now.todayIndex)
    assertEquals(0, now.weeksAgo)
    assertEquals("2026-11-15", now.start)
  }

  @Test
  fun today_moves_along_the_week_after_midnight() {
    val thursday = WidgetFigures.weekNow("2026-11-18", week(3), "2026-11-19")
    assertEquals(4, thursday.todayIndex)
    assertEquals(0, thursday.weeksAgo)
    val saturday = WidgetFigures.weekNow("2026-11-18", week(3), "2026-11-21")
    assertEquals(6, saturday.todayIndex)
  }

  @Test
  fun a_week_that_has_ended_has_no_today() {
    val sunday = WidgetFigures.weekNow("2026-11-18", week(3), "2026-11-22")
    assertEquals(-1, sunday.todayIndex)
    assertEquals(1, sunday.weeksAgo)
    assertEquals("2026-11-15", sunday.start)
    assertEquals(1, WidgetFigures.weekNow("2026-11-18", week(3), "2026-11-28").weeksAgo)
    assertEquals(2, WidgetFigures.weekNow("2026-11-18", week(3), "2026-11-29").weeksAgo)
  }

  @Test
  fun a_phone_whose_day_is_before_the_week_has_no_today_either() {
    // Another device, a zone ahead, published Sunday's figures on the phone's Saturday
    val now = WidgetFigures.weekNow("2026-11-15", week(0), "2026-11-14")
    assertEquals(-1, now.todayIndex)
    assertEquals(0, now.weeksAgo)
  }

  @Test
  fun the_pages_word_stands_when_the_week_cant_be_placed() {
    val unmarked = WidgetFigures.weekNow("2026-11-18", week(null), "2026-11-25")
    assertEquals(-1, unmarked.todayIndex)
    assertEquals(0, unmarked.weeksAgo)
    assertNull(unmarked.start)
    val oddDay = WidgetFigures.weekNow("someday", week(3), "2026-11-25")
    assertEquals(3, oddDay.todayIndex)
    assertEquals(0, oddDay.weeksAgo)
    val oddToday = WidgetFigures.weekNow("2026-11-18", week(3), "")
    assertEquals(3, oddToday.todayIndex)
  }

  // ----- The Calendar -----

  private val rows =
    JSONArray(
      """
      [ { "kind": "week", "date": "2026-11-08" },
        { "kind": "day", "date": "2026-11-10" },
        { "kind": "week", "date": "2026-11-15" },
        { "kind": "day", "date": "2026-11-18" },
        { "kind": "week", "date": "2026-11-29" },
        { "kind": "day", "date": "2026-12-01" } ]
      """
    )

  @Test
  fun the_calendar_opens_at_the_week_today_is_in() {
    assertEquals(2, WidgetFigures.thisWeekRow(rows, "2026-11-18", 2))
    assertEquals(2, WidgetFigures.thisWeekRow(rows, "2026-11-15", 0))
    // A week with nothing in it isn't listed: the one before it is the nearest
    assertEquals(2, WidgetFigures.thisWeekRow(rows, "2026-11-24", 0))
    assertEquals(4, WidgetFigures.thisWeekRow(rows, "2026-11-30", 2))
    assertEquals(0, WidgetFigures.thisWeekRow(rows, "2026-11-09", 2))
  }

  @Test
  fun the_calendar_keeps_the_pages_week_when_none_has_begun() {
    assertEquals(2, WidgetFigures.thisWeekRow(rows, "2026-11-01", 2))
    assertEquals(5, WidgetFigures.thisWeekRow(JSONArray("""[ 7, { "kind": "week" } ]"""), "2026-11-18", 5))
  }

  private fun dayRow(date: String, badges: String) = json("""{ "date": "$date", "badges": $badges }""")

  private fun kinds(badges: List<WidgetFigures.Badge>) = badges.map { "${it.kind}:${it.text}" }

  @Test
  fun badges_stay_as_written_until_the_clock_moves_them() {
    val row = dayRow("2026-11-18", """[ { "kind": "release", "text": "$40" }, { "kind": "opens", "text": "6:25 PM" } ]""")
    assertEquals(
      listOf("release:$40", "opens:6:25 PM"),
      kinds(WidgetFigures.badgesNow(row, "2026-11-18", opened = false, openNow = "Open now", room = 3))
    )
    assertEquals(emptyList<String>(), kinds(WidgetFigures.badgesNow(json("{}"), "2026-11-18", false, "Open now", 3)))
  }

  @Test
  fun the_opening_badge_becomes_open_now_on_todays_row() {
    val row = dayRow("2026-11-18", """[ { "kind": "opens", "text": "6:25 PM" } ]""")
    assertEquals(listOf("openNow:Open now"), kinds(WidgetFigures.badgesNow(row, "2026-11-18", true, "Open now", 3)))
    // Opened yesterday: the badge goes from its day, and today's row says so
    assertEquals(emptyList<String>(), kinds(WidgetFigures.badgesNow(row, "2026-11-19", true, "Open now", 3)))
    val today = dayRow("2026-11-19", "[]")
    assertEquals(listOf("openNow:Open now"), kinds(WidgetFigures.badgesNow(today, "2026-11-19", true, "Open now", 3)))
    // The page's own Open now isn't said twice
    val said = dayRow("2026-11-19", """[ { "kind": "openNow", "text": "Open now" } ]""")
    assertEquals(listOf("openNow:Open now"), kinds(WidgetFigures.badgesNow(said, "2026-11-19", true, "Open now", 3)))
  }

  @Test
  fun open_now_leaves_a_day_that_is_no_longer_today() {
    val row = dayRow("2026-11-18", """[ { "kind": "openNow", "text": "Open now" }, { "kind": "withdrawal", "text": "$9" } ]""")
    assertEquals(listOf("withdrawal:$9"), kinds(WidgetFigures.badgesNow(row, "2026-11-19", false, "Open now", 3)))
  }

  @Test
  fun a_release_that_was_ahead_is_a_plain_one_once_its_day_has_passed() {
    val row = dayRow("2026-11-18", """[ { "kind": "releaseAhead", "text": "~$40" } ]""")
    assertEquals(listOf("releaseAhead:~$40"), kinds(WidgetFigures.badgesNow(row, "2026-11-18", false, "Open now", 3)))
    assertEquals(listOf("release:~$40"), kinds(WidgetFigures.badgesNow(row, "2026-11-19", false, "Open now", 3)))
  }

  @Test
  fun a_day_keeps_only_the_badges_it_has_room_for() {
    val row =
      dayRow(
        "2026-11-18",
        """[ { "kind": "release", "text": "1" }, { "kind": "withdrawal", "text": "2" }, { "kind": "withdrawal", "text": "3" }, 4 ]"""
      )
    assertEquals(
      listOf("release:1", "withdrawal:2", "withdrawal:3"),
      kinds(WidgetFigures.badgesNow(row, "2026-11-18", true, "Open now", 3))
    )
  }

  // ----- Payouts -----

  private val held = { day: String -> "$day (held)" }

  private fun payouts(now: Long) =
    json(
      """
      { "amount": "$100",
        "growth": { "cents": 10000, "estimated": false, "steps": [
          { "atMs": ${now + hour}, "cents": 2000, "estimated": false },
          { "atMs": ${now + 2 * hour}, "cents": 3050, "estimated": true } ] },
        "releases": [
          { "day": "Wed, Nov 18", "amount": "$50", "held": true, "parts": [
            { "atMs": ${now + hour}, "cents": 2000, "estimated": false },
            { "atMs": ${now + 2 * hour}, "cents": 3000, "estimated": true } ] },
          { "day": "Thu, Nov 19", "amount": "~$75", "parts": [
            { "atMs": ${now + 24 * hour}, "cents": 7500, "estimated": true } ] },
          { "day": "Fri, Nov 20", "amount": "$12" } ] }
      """
    )

  private fun listed(releases: List<WidgetFigures.Release>) = releases.map { "${it.day}: ${it.amount}" }

  @Test
  fun release_days_stand_as_written_until_one_of_their_parts_passes() {
    assertEquals(
      listOf("Wed, Nov 18 (held): $50", "Thu, Nov 19: ~$75", "Fri, Nov 20: $12"),
      listed(WidgetFigures.releasesLeft(payouts(noon), noon, held))
    )
  }

  @Test
  fun a_release_days_parts_go_as_their_time_passes_and_the_day_with_its_last() {
    val figures = payouts(noon)
    // The first part has gone: what's left is added up, an estimate if any of it is
    assertEquals(
      listOf("Wed, Nov 18 (held): ~$30", "Thu, Nov 19: ~$75", "Fri, Nov 20: $12"),
      listed(WidgetFigures.releasesLeft(figures, noon + hour, held))
    )
    assertEquals(
      listOf("Thu, Nov 19: ~$75", "Fri, Nov 20: $12"),
      listed(WidgetFigures.releasesLeft(figures, noon + 2 * hour, held))
    )
    // A day without parts (an older snapshot) stays
    assertEquals(listOf("Fri, Nov 20: $12"), listed(WidgetFigures.releasesLeft(figures, noon + 48 * hour, held)))
    assertEquals(emptyList<String>(), listed(WidgetFigures.releasesLeft(json("{}"), noon, held)))
  }

  @Test
  fun the_withdrawal_takes_each_release_since_it_was_worked_out() {
    val figures = payouts(noon)
    assertEquals("$100", WidgetFigures.withdrawalNow(figures, noon))
    assertEquals("$120", WidgetFigures.withdrawalNow(figures, noon + hour))
    // The sum is rounded, not each release: $150.50, and an estimate now
    assertEquals("~$151", WidgetFigures.withdrawalNow(figures, noon + 2 * hour))
    assertEquals("$7", WidgetFigures.withdrawalNow(json("""{ "amount": "$7" }"""), noon))
    assertEquals(
      "~$8",
      WidgetFigures.withdrawalNow(
        json("""{ "amount": "x", "growth": { "cents": 700, "estimated": true, "steps": [ { "atMs": 1, "cents": 100 } ] } }"""),
        noon
      )
    )
  }

  @Test
  fun the_figures_next_change_at_the_soonest_release_still_ahead() {
    val snapshot = JSONObject().put("payouts", payouts(noon))
    assertEquals(noon + hour, WidgetFigures.nextReleaseAt(snapshot, noon))
    assertEquals(noon + 2 * hour, WidgetFigures.nextReleaseAt(snapshot, noon + hour))
    assertEquals(noon + 24 * hour, WidgetFigures.nextReleaseAt(snapshot, noon + 2 * hour))
    assertNull(WidgetFigures.nextReleaseAt(snapshot, noon + 24 * hour))
    assertNull(WidgetFigures.nextReleaseAt(json("""{ "payouts": null }"""), noon))
    assertNull(WidgetFigures.nextReleaseAt(json("""{ "payouts": { "amount": "$1" } }"""), noon))
  }

  // ----- Another device's figures -----

  @Test
  fun a_cloud_time_is_read_to_the_millisecond() {
    assertEquals(noon, WidgetFigures.millis("2026-11-18T12:00:00Z"))
    assertEquals(noon + 123, WidgetFigures.millis("2026-11-18T12:00:00.123456Z"))
    assertEquals(noon + 500, WidgetFigures.millis("2026-11-18T12:00:00.5Z"))
  }

  private fun figures(day: String, zone: String? = null) =
    JSONObject().put("day", day).put("zone", zone ?: JSONObject.NULL)

  private fun kept(day: String, updatedAtMs: Long) = JSONObject().put("day", day).put("updatedAtMs", updatedAtMs)

  @Test
  fun published_figures_are_taken_when_none_are_kept() {
    assertTrue(WidgetFigures.takes(figures("2026-11-18"), noon, null, confirmedMs = noon + hour))
  }

  @Test
  fun published_figures_must_be_newer_than_the_kept_ones_and_the_pages_last_word() {
    val mine = kept("2026-11-18", noon)
    assertTrue(WidgetFigures.takes(figures("2026-11-18"), noon + 1, mine, confirmedMs = 0))
    assertFalse(WidgetFigures.takes(figures("2026-11-18"), noon, mine, confirmedMs = 0))
    // The page had its figures current after these were written
    assertFalse(WidgetFigures.takes(figures("2026-11-18"), noon + minute, mine, confirmedMs = noon + hour))
    assertTrue(WidgetFigures.takes(figures("2026-11-19"), noon + minute, mine, confirmedMs = 0))
  }

  @Test
  fun a_waking_devices_figures_for_a_day_gone_by_are_refused() {
    val mine = kept("2026-11-18", noon)
    // Written on the 18th in New York, about the 17th: stale there too
    assertFalse(WidgetFigures.takes(figures("2026-11-17", "America/New_York"), noon + hour, mine, 0))
    // Older publishers don't say their zone, nor does an odd one: the phone's days decide
    assertFalse(WidgetFigures.takes(figures("2026-11-17"), noon + hour, mine, 0))
    assertFalse(WidgetFigures.takes(figures("2026-11-17", "Mars/Olympus"), noon + hour, mine, 0))
  }

  @Test
  fun a_device_in_a_zone_behind_publishes_its_own_today() {
    // 03:00 UTC on the 19th: the phone (kept: the 19th) is ahead of New York, where it's still the 18th
    val written = noon + 15 * hour
    val mine = kept("2026-11-19", written - hour)
    assertTrue(WidgetFigures.takes(figures("2026-11-18", "America/New_York"), written, mine, 0))
  }

  // ----- Past midnight: the session's figures -----

  /**
   * Writing, begun yesterday (11-18) and still running: today's figures are
   * the new day's (written after midnight), or yesterday's (`snapshotDay`,
   * written before). Its session has had three hours, $40 of them before
   * this timer, which has run two at $60 an hour.
   */
  private fun overnight(snapshotDay: String = "2026-11-19", session: Boolean = true, countingFrom: String = "${noon - 2 * hour}"): JSONObject {
    val figures =
      """
      { "money": "~$160", "time": "3h 0m", "countingFromMs": ${noon - 3 * hour}, "timeMs": null,
        "earning": { "baseCents": 4000, "perHourCents": 6000, "fromMs": ${noon - 2 * hour} },
        "moneyCents": null, "perHourCents": 6000 }
      """
    return json(
      """
      { "day": "$snapshotDay",
        "timer": { "task": "Writing", "countingFromMs": $countingFrom, "perHourCents": 6000, "day": "2026-11-18",
                   "session": ${if (session) figures else "null"} },
        "today": { "money": "$0", "time": "0m", "countingFromMs": null, "timeMs": 0, "earning": null, "moneyCents": 0 } }
      """
    )
  }

  @Test
  fun past_the_timers_day_its_sessions_figures_are_shown() {
    val after = "2026-11-19"
    // Written after midnight, or before it and not since
    for (written in listOf(overnight(), overnight(snapshotDay = "2026-11-18"))) {
      val shown = WidgetFigures.shown(written, after)!!
      assertEquals(WidgetFigures.Kind.SESSION, shown.kind)
      assertEquals("3h 0m", shown.figures.getString("time"))
      assertEquals("~$160", WidgetFigures.todayMoney(shown.figures, running = true, now = noon))
    }
    // On the timer's own day, today's
    assertEquals(WidgetFigures.Kind.TODAY, WidgetFigures.shown(overnight(snapshotDay = "2026-11-18"), "2026-11-18")!!.kind)
    // Without a session (an older TaskMint's figures): today's, or the day gone by's
    assertEquals(WidgetFigures.Kind.TODAY, WidgetFigures.shown(overnight(session = false), after)!!.kind)
    assertEquals(
      WidgetFigures.Kind.PAST,
      WidgetFigures.shown(overnight(snapshotDay = "2026-11-18", session = false), after)!!.kind
    )
    assertEquals(WidgetFigures.Kind.PAST, WidgetFigures.shown(running("2026-11-18", 6_000), after)!!.kind)
    assertNull(WidgetFigures.shown(null, after))
    assertNull(WidgetFigures.shown(json("""{ "day": "$after", "timer": null }"""), after))
  }

  @Test
  fun the_sessions_money_ticks_past_midnight() {
    val after = "2026-11-19"
    assertTrue(WidgetFigures.ticks(overnight(), after))
    assertTrue(WidgetFigures.ticks(overnight(snapshotDay = "2026-11-18"), after))
    // $160.00 at $60 an hour: the next dollar half a minute off, drawn at most once a minute
    assertEquals(noon + minute, WidgetFigures.nextDollarAt(overnight(), noon, after))
    // Drawn as the session's clock turns
    assertEquals(noon - 3 * hour, WidgetFigures.tickFrom(overnight(), after))
    // Paused, it stands still
    assertFalse(WidgetFigures.ticks(overnight(countingFrom = "null"), after))
  }

  @Test
  fun a_buttons_action_brings_the_timers_session_with_it() {
    val after = "2026-11-19"
    // Paused past midnight, before the page has written the new day's figures
    val pause =
      acted(
        """
        { "task": "Writing", "countingFromMs": null, "beganToday": false, "day": "2026-11-18",
          "session": { "timeMs": ${3 * hour + hour / 2}, "cents": 19000, "baseCents": 4000, "perHourCents": 6000 } }
        """
      )
    val paused = WidgetFigures.afterAction(overnight(snapshotDay = "2026-11-18"), pause, noon + hour / 2, after)
    val timer = paused.getJSONObject("timer")
    assertEquals("2026-11-18", timer.getString("day"))
    val session = timer.getJSONObject("session")
    assertTrue(session.isNull("countingFromMs"))
    assertTrue(session.isNull("earning"))
    assertEquals(3 * hour + hour / 2, session.getLong("timeMs"))
    assertEquals("3h 30m", session.getString("time"))
    assertEquals(19_000, session.getInt("moneyCents"))
    assertEquals("~$190", session.getString("money"))
    assertEquals(6_000, session.getInt("perHourCents"))
    assertEquals(WidgetFigures.Kind.SESSION, WidgetFigures.shown(paused, after)!!.kind)
    assertFalse(WidgetFigures.ticks(paused, after))

    // Resumed half an hour later: counting on from 3h 30m and $190
    val resume =
      acted(
        """
        { "task": "Writing", "countingFromMs": ${noon + hour - 5 * hour / 2}, "beganToday": false, "day": "2026-11-18",
          "session": { "timeMs": ${3 * hour + hour / 2}, "cents": 19000, "baseCents": 4000, "perHourCents": 6000 } }
        """
      )
    val resumed = WidgetFigures.afterAction(paused, resume, noon + hour, after)
    val counting = resumed.getJSONObject("timer").getJSONObject("session")
    assertEquals(noon + hour - (3 * hour + hour / 2), counting.getLong("countingFromMs"))
    assertTrue(counting.isNull("timeMs"))
    assertTrue(counting.isNull("moneyCents"))
    assertEquals("~$190", WidgetFigures.todayMoney(counting, running = true, now = noon + hour))
    assertEquals("~$220", WidgetFigures.todayMoney(counting, running = true, now = noon + 3 * hour / 2))
    assertTrue(WidgetFigures.ticks(resumed, after))

    // A timer with no rate counts its time, its money standing at the others'
    val unpaid =
      acted(
        """
        { "task": "Chores", "countingFromMs": $noon, "beganToday": false, "day": "2026-11-18",
          "session": { "timeMs": ${2 * hour}, "cents": 4000, "baseCents": 4000, "perHourCents": null } }
        """
      )
    val chores = WidgetFigures.afterAction(overnight(), unpaid, noon, after).getJSONObject("timer").getJSONObject("session")
    assertEquals(noon - 2 * hour, chores.getLong("countingFromMs"))
    assertTrue(chores.isNull("earning"))
    assertEquals(4_000, chores.getInt("moneyCents"))
    assertTrue(chores.isNull("perHourCents"))

    // Stopped: no session, and the new day's figures as they were
    val stopped = WidgetFigures.afterAction(resumed, acted("null"), noon + 2 * hour, after)
    assertTrue(stopped.isNull("timer"))
    assertEquals(WidgetFigures.Kind.PAST, WidgetFigures.shown(stopped, after)!!.kind)
  }

  // ----- A timer button pressed on the phone -----

  private val day = "2026-11-18"

  /** The page's snapshot with nothing running: $40 and 2 hours today, Writing used last at $60 an hour. */
  private fun idle(start: String = """{ "taskId": "t", "task": "Writing", "perHourCents": 6000 }""") =
    json(
      """
      { "version": 2, "updatedAtMs": 1, "day": "$day", "timer": null, "start": $start,
        "today": { "money": "$40", "time": "2h 0m", "countingFromMs": null, "timeMs": ${2 * hour},
                   "earning": null, "moneyCents": 4000, "goalPercent": 50,
                   "week": { "money": "$300", "time": "15h 0m", "goalPercent": 40 } },
        "week": { "goalPercent": 40 } }
      """
    )

  private fun acted(timer: String) = json("""{ "done": true, "timer": $timer }""")

  /** An object's fields as text, whatever order they're kept in. */
  private fun fields(of: JSONObject): Map<String, String> = of.keys().asSequence().associateWith { of.get(it).toString() }

  /** Writing counting from `at` (a start, or a resume): its session as Headless.act says, without other timers. */
  private fun started(at: Long, beganToday: Boolean = true) =
    acted(
      """
      { "task": "Writing", "countingFromMs": $at, "beganToday": $beganToday, "day": "${if (beganToday) day else "2026-11-17"}",
        "session": { "timeMs": 0, "cents": 0, "baseCents": 0, "perHourCents": 6000 } }
      """
    )

  private val pausedTimer = acted("""{ "task": "Writing", "countingFromMs": null, "beganToday": true }""")

  @Test
  fun start_sets_todays_time_and_money_counting() {
    val after = WidgetFigures.afterAction(idle(), started(noon), noon, day)
    assertEquals(noon, after.getLong("updatedAtMs"))
    val timer = after.getJSONObject("timer")
    assertEquals(
      fields(json("""{ "task": "Writing", "countingFromMs": $noon, "perHourCents": 6000, "day": "$day" }""")),
      fields(JSONObject(timer.toString()).apply { remove("session") })
    )
    // Its session, just begun, counts too (for after midnight)
    assertEquals(noon, timer.getJSONObject("session").getLong("countingFromMs"))
    val today = after.getJSONObject("today")
    // Two hours stood: the clock counts from two hours ago
    assertEquals(noon - 2 * hour, today.getLong("countingFromMs"))
    assertTrue(today.isNull("timeMs"))
    assertTrue(today.isNull("moneyCents"))
    assertEquals("~$40", today.getString("money"))
    // and the money grows from the $40 at the task's rate
    assertEquals("~$70", WidgetFigures.todayMoney(today, running = true, now = noon + hour / 2))
    assertEquals(noon + minute, WidgetFigures.nextDollarAt(after, noon, day))
    // What the page alone works out stays
    assertEquals(50, today.getInt("goalPercent"))
    assertEquals(40, today.getJSONObject("week").whole("goalPercent"))
    assertEquals(40, after.getJSONObject("week").whole("goalPercent"))
  }

  @Test
  fun a_snapshot_without_the_weekly_goal_reads_as_none() {
    // No weekly goal, and an older TaskMint's figures (no field at all)
    assertNull(json("""{ "money": "$300", "time": "15h 0m", "goalPercent": null }""").whole("goalPercent"))
    assertNull(json("""{ "money": "$300", "time": "15h 0m" }""").whole("goalPercent"))
  }

  @Test
  fun pause_stands_the_figures_where_they_had_got_to_and_resume_counts_on() {
    val running = WidgetFigures.afterAction(idle(), started(noon), noon, day)
    val paused = WidgetFigures.afterAction(running, pausedTimer, noon + hour / 2, day)
    val today = paused.getJSONObject("today")
    assertTrue(paused.getJSONObject("timer").isNull("countingFromMs"))
    assertEquals(6_000, paused.getJSONObject("timer").getInt("perHourCents"))
    assertTrue(today.isNull("countingFromMs"))
    assertTrue(today.isNull("earning"))
    assertEquals(2 * hour + hour / 2, today.getLong("timeMs"))
    assertEquals("2h 30m", today.getString("time"))
    assertEquals(7_000, today.getInt("moneyCents"))
    assertEquals("~$70", today.getString("money"))
    assertNull(WidgetFigures.nextDollarAt(paused, noon + hour, day))

    // Resumed an hour later: the time counts on from 2h 30m, the money from $70
    val resumed = WidgetFigures.afterAction(paused, started(noon + hour), noon + 3 * hour / 2, day)
    val counting = resumed.getJSONObject("today")
    assertEquals(noon + 3 * hour / 2 - (2 * hour + hour / 2), counting.getLong("countingFromMs"))
    assertEquals("~$100", WidgetFigures.todayMoney(counting, running = true, now = noon + 2 * hour))
  }

  @Test
  fun stop_takes_the_timer_away_and_leaves_the_day_standing() {
    val running = WidgetFigures.afterAction(idle(), started(noon), noon, day)
    val stopped = WidgetFigures.afterAction(running, acted("null"), noon + hour, day)
    assertTrue(stopped.isNull("timer"))
    assertEquals("~$100", stopped.getJSONObject("today").getString("money"))
    assertEquals(3 * hour, stopped.getJSONObject("today").getLong("timeMs"))
  }

  @Test
  fun stop_can_leave_another_tasks_paused_timer_whose_rate_isnt_known() {
    val running = WidgetFigures.afterAction(idle(), started(noon), noon, day)
    // Editing waited paused while Writing ran: it's the live timer once Writing stops
    val left = acted("""{ "task": "Editing", "countingFromMs": null, "beganToday": true }""")
    val stopped = WidgetFigures.afterAction(running, left, noon + hour, day)
    val timer = stopped.getJSONObject("timer")
    assertEquals("Editing", timer.getString("task"))
    assertTrue(timer.isNull("countingFromMs"))
    // Not Writing's $60 an hour
    assertTrue(timer.isNull("perHourCents"))
    assertEquals("~$100", stopped.getJSONObject("today").getString("money"))

    // Resumed here, its time counts and the money stands until the page says what it adds
    val resumed = acted("""{ "task": "Editing", "countingFromMs": ${noon + hour}, "beganToday": true }""")
    val today = WidgetFigures.afterAction(stopped, resumed, noon + hour, day).getJSONObject("today")
    assertEquals(noon + hour - 3 * hour, today.getLong("countingFromMs"))
    assertTrue(today.isNull("earning"))
    assertEquals(10_000, today.getInt("moneyCents"))
  }

  private fun withTimer(timer: String) = json("""{ "timer": $timer }""")

  @Test
  fun a_published_timer_is_the_phones_own_when_its_the_same_one() {
    val running = withTimer("""{ "task": "Writing", "countingFromMs": $noon, "perHourCents": 6000 }""")
    // As another device words it: no rate needed, and a moment's difference allowed
    assertTrue(WidgetFigures.sameTimer(running, withTimer("""{ "task": "Writing", "countingFromMs": ${noon + 1_500} }""")))
    assertFalse(WidgetFigures.sameTimer(running, withTimer("""{ "task": "Writing", "countingFromMs": ${noon + minute} }""")))
    assertFalse(WidgetFigures.sameTimer(running, withTimer("""{ "task": "Editing", "countingFromMs": $noon }""")))
    // Paused there, or stopped
    assertFalse(WidgetFigures.sameTimer(running, withTimer("""{ "task": "Writing", "countingFromMs": null }""")))
    assertFalse(WidgetFigures.sameTimer(running, withTimer("null")))

    val paused = withTimer("""{ "task": "Writing", "countingFromMs": null }""")
    assertTrue(WidgetFigures.sameTimer(paused, withTimer("""{ "task": "Writing", "countingFromMs": null }""")))
    assertFalse(WidgetFigures.sameTimer(paused, running))

    // Nothing running on either
    assertTrue(WidgetFigures.sameTimer(withTimer("null"), withTimer("null")))
    assertFalse(WidgetFigures.sameTimer(withTimer("null"), running))
  }

  @Test
  fun the_money_stands_when_the_task_adds_none() {
    // No rate, or the day's money is the site's
    val unpaid = idle("""{ "taskId": "t", "task": "Writing", "perHourCents": null }""")
    val today = WidgetFigures.afterAction(unpaid, started(noon), noon, day).getJSONObject("today")
    assertEquals(noon - 2 * hour, today.getLong("countingFromMs"))
    assertTrue(today.isNull("earning"))
    assertEquals("$40", today.getString("money"))
    assertEquals(4_000, today.getInt("moneyCents"))
  }

  @Test
  fun a_snapshot_without_the_moneys_cents_keeps_its_money_as_written() {
    // An older TaskMint's, taken from another device and since made the phone's own
    val older = idle().apply { getJSONObject("today").remove("moneyCents") }
    val today = WidgetFigures.afterAction(older, started(noon), noon, day).getJSONObject("today")
    assertEquals(noon - 2 * hour, today.getLong("countingFromMs"))
    assertTrue(today.isNull("earning"))
    assertEquals("$40", today.getString("money"))
  }

  @Test
  fun a_timer_begun_on_an_earlier_day_leaves_today_standing() {
    val today = WidgetFigures.afterAction(idle(), started(noon - 30 * hour, beganToday = false), noon, day).getJSONObject("today")
    assertTrue(today.isNull("countingFromMs"))
    assertEquals(2 * hour, today.getLong("timeMs"))
    assertTrue(today.isNull("earning"))
  }

  @Test
  fun figures_from_a_day_gone_by_keep_all_but_the_timer() {
    val after = WidgetFigures.afterAction(idle(), started(noon), noon, "2026-11-19")
    assertEquals(noon, after.getJSONObject("timer").getLong("countingFromMs"))
    assertEquals(fields(idle().getJSONObject("today")), fields(after.getJSONObject("today")))
    // (and a snapshot with no figures for today at all)
    val bare = json("""{ "day": "$day", "timer": null, "start": null }""")
    assertTrue(WidgetFigures.afterAction(bare, started(noon), noon, day).getJSONObject("timer").isNull("perHourCents"))
  }

  // ----- Fitting a figure to its room -----

  @Test
  fun a_figures_marks_are_narrower_than_its_digits() {
    assertEquals(3 * 0.58f, WidgetFigures.widthEm("$45"), 0.001f)
    // "20:44:57": six digits and two colons
    assertEquals(6 * 0.58f + 2 * 0.27f, WidgetFigures.widthEm("20:44:57"), 0.001f)
    assertEquals(0f, WidgetFigures.widthEm(""), 0.001f)
  }

  @Test
  fun a_figure_keeps_its_size_while_it_fits() {
    assertEquals(34f, WidgetFigures.fitSp(34f, "$45", availableDp = 168f, fontScale = 1f))
    assertEquals(34f, WidgetFigures.fitSp(34f, "", availableDp = 10f, fontScale = 1f))
    // A font scale that makes no sense counts as none
    assertEquals(34f, WidgetFigures.fitSp(34f, "$45", availableDp = 168f, fontScale = 0f))
  }

  @Test
  fun a_long_figure_or_big_text_is_drawn_smaller_to_fit() {
    // "~$12,345" in a narrow widget (78dp across): 7 × 0.58 + 0.27 = 4.33em, 147dp at 34sp
    assertEquals(18f, WidgetFigures.fitSp(34f, "~$12,345", availableDp = 78f, fontScale = 1f))
    // A figure that fits, until the phone's text is at its largest
    assertEquals(34f, WidgetFigures.fitSp(34f, "$1,234", availableDp = 168f, fontScale = 1f))
    assertEquals(26f, WidgetFigures.fitSp(34f, "$1,234", availableDp = 168f, fontScale = 2f))
  }

  @Test
  fun a_figure_never_goes_below_a_readable_size() {
    assertEquals(14f, WidgetFigures.fitSp(34f, "~$1,234,567", availableDp = 40f, fontScale = 2f))
  }

  // ----- The widgets' sizes -----

  @Test
  fun a_widgets_size_class_follows_its_size() {
    assertEquals(Fit(Height.ROW, narrow = true, roomy = false), Fit.of(110f, 40f))
    assertEquals(Fit(Height.ROW, narrow = false, roomy = false), Fit.of(200f, 169f))
    assertEquals(Fit(Height.CARD, narrow = false, roomy = true), Fit.of(300f, 170f))
    assertEquals(Fit(Height.TALL, narrow = true, roomy = false), Fit.of(199f, 290f))
  }
}
