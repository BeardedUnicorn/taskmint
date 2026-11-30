package com.taskmint.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** When a timer button's round is tried again or given up (TimerSyncRules). */
class TimerSyncRulesTest {
  private val pressedAt = 1_796_443_200_000L
  private val soon = pressedAt + 5_000

  @Test
  fun a_synced_round_is_done() {
    for (action in listOf(true, false)) {
      assertEquals(AfterRound.DONE, TimerSyncRules.after(action, action, true, null, pressedAt, soon, 0))
    }
  }

  @Test
  fun only_sending_is_tried_again_a_few_times_while_the_cloud_may_get_through() {
    for (reason in listOf("offline", "busy", "failed", null)) {
      assertEquals(AfterRound.AGAIN, TimerSyncRules.after(false, false, false, reason, pressedAt, soon, 0))
      assertEquals(AfterRound.DONE, TimerSyncRules.after(false, false, false, reason, pressedAt, soon, TimerSyncRules.SEND_TRIES - 1))
    }
    // Not linked, never read, refused, a conflict: the page sees to it
    for (reason in listOf("notLinked", "notSynced", "refused", "conflict")) {
      assertEquals(AfterRound.DONE, TimerSyncRules.after(false, false, false, reason, pressedAt, soon, 0))
    }
  }

  @Test
  fun an_action_done_but_not_sent_is_sent_in_a_round_of_its_own() {
    assertEquals(AfterRound.SEND_LATER, TimerSyncRules.after(true, true, false, "offline", pressedAt, soon, 0))
    // Even late: it was done in time
    assertEquals(AfterRound.SEND_LATER, TimerSyncRules.after(true, true, false, "busy", pressedAt, pressedAt + 600_000, 3))
    assertEquals(AfterRound.DONE, TimerSyncRules.after(true, true, false, "refused", pressedAt, soon, 0))
  }

  @Test
  fun an_action_not_done_is_tried_again_in_time_then_given_up() {
    assertEquals(AfterRound.AGAIN, TimerSyncRules.after(true, false, false, "offline", pressedAt, soon, 0))
    assertEquals(AfterRound.AGAIN, TimerSyncRules.after(true, false, false, null, pressedAt, soon, 2))
    val late = pressedAt + TimerSyncRules.ACT_WITHIN_MS
    assertEquals(AfterRound.GIVE_UP, TimerSyncRules.after(true, false, false, "offline", pressedAt, late, 1))
    // Nothing a try again would change
    for (reason in listOf("notLinked", "notSynced", "refused", "conflict")) {
      assertEquals(AfterRound.GIVE_UP, TimerSyncRules.after(true, false, false, reason, pressedAt, soon, 0))
    }
  }

  @Test
  fun a_press_is_in_time_for_a_while_after_it() {
    assertTrue(TimerSyncRules.inTime(pressedAt, pressedAt))
    assertTrue(TimerSyncRules.inTime(pressedAt, pressedAt + TimerSyncRules.ACT_WITHIN_MS - 1))
    assertFalse(TimerSyncRules.inTime(pressedAt, pressedAt + TimerSyncRules.ACT_WITHIN_MS))
    // A clock set back since: not to be trusted
    assertFalse(TimerSyncRules.inTime(pressedAt, pressedAt - 1))
  }

  @Test
  fun the_button_says_whats_on_its_way_while_its_fresh() {
    val mark = TimerSyncRules.mark("pause", pressedAt)
    assertEquals("$pressedAt pause", mark)
    assertEquals("pause", TimerSyncRules.pressing(mark, pressedAt))
    assertEquals("pause", TimerSyncRules.pressing(mark, pressedAt + TimerSyncRules.PRESSING_MS - 1))
    assertNull(TimerSyncRules.pressing(mark, pressedAt + TimerSyncRules.PRESSING_MS))
    assertNull(TimerSyncRules.pressing(mark, pressedAt - 1))
    // An action with a space of its own stays whole
    assertEquals("start-task:a b", TimerSyncRules.pressing(TimerSyncRules.mark("start-task:a b", pressedAt), soon))
    for (unreadable in listOf(null, "", "pause", "soon pause")) {
      assertNull(TimerSyncRules.pressing(unreadable, soon))
    }
  }
}
