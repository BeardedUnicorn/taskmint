package com.taskmint.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** When the withdrawal notice shows what (WithdrawalNoticePhase). */
class WithdrawalNoticePhaseTest {
  private val hour = 3_600_000L
  /** 2026-12-04 21:00:59.999 MST, a withdrawal's due time. */
  private val due = 1_796_443_259_999L
  private val showFrom = due - 12 * hour

  @Test
  fun nothing_shows_before_its_time_then_the_countdown_then_ready() {
    assertEquals(NoticePhase.NONE, WithdrawalNoticePhase.of(showFrom - 1, showFrom, due, null))
    assertEquals(NoticePhase.UPCOMING, WithdrawalNoticePhase.of(showFrom, showFrom, due, null))
    assertEquals(NoticePhase.UPCOMING, WithdrawalNoticePhase.of(due - 1, showFrom, due, null))
    assertEquals(NoticePhase.READY, WithdrawalNoticePhase.of(due, showFrom, due, null))
    // And stays ready until it's taken down
    assertEquals(NoticePhase.READY, WithdrawalNoticePhase.of(due + 72 * hour, showFrom, due, null))
  }

  @Test
  fun one_set_late_shows_at_once() {
    assertEquals(NoticePhase.UPCOMING, WithdrawalNoticePhase.of(due - hour, due - 24 * hour, due, null))
  }

  @Test
  fun a_swiped_phase_stays_gone_until_the_next_one() {
    assertEquals(NoticePhase.NONE, WithdrawalNoticePhase.of(due - hour, showFrom, due, NoticePhase.UPCOMING))
    assertEquals(NoticePhase.READY, WithdrawalNoticePhase.of(due, showFrom, due, NoticePhase.UPCOMING))
    assertEquals(NoticePhase.NONE, WithdrawalNoticePhase.of(due + hour, showFrom, due, NoticePhase.READY))
  }

  @Test
  fun what_was_swiped_is_kept_for_its_own_withdrawal_only() {
    val key = WithdrawalNoticePhase.key(due, NoticePhase.UPCOMING)
    assertEquals("$due:UPCOMING", key)
    assertEquals(NoticePhase.UPCOMING, WithdrawalNoticePhase.phaseOf(key, due))
    // Another withdrawal, nothing kept, or something unreadable
    assertNull(WithdrawalNoticePhase.phaseOf(key, due + 1))
    assertNull(WithdrawalNoticePhase.phaseOf(null, due))
    assertNull(WithdrawalNoticePhase.phaseOf("$due:LATER", due))
  }
}
