package com.taskmint.android

/** What the withdrawal notice shows: nothing, the countdown to the withdrawal, or that it's ready. */
enum class NoticePhase {
  NONE,
  UPCOMING,
  READY,
}

/**
 * When the withdrawal notice shows what (WithdrawalNotice.kt draws it).
 * Nothing here touches Android, so it's under test
 * (src/test: WithdrawalNoticePhaseTest).
 */
object WithdrawalNoticePhase {
  /**
   * The phase at [nowMs] of a notice shown from [showFromMs], counting down
   * to [dueMs], then ready; NONE while it's the phase the user swiped away
   * ([dismissed]), which lasts until the next phase.
   */
  fun of(nowMs: Long, showFromMs: Long, dueMs: Long, dismissed: NoticePhase?): NoticePhase {
    val phase =
      when {
        nowMs >= dueMs -> NoticePhase.READY
        nowMs >= showFromMs -> NoticePhase.UPCOMING
        else -> NoticePhase.NONE
      }
    return if (phase == dismissed) NoticePhase.NONE else phase
  }

  /** The key of what's showing (or was swiped away): the withdrawal and its phase. */
  fun key(dueMs: Long, phase: NoticePhase): String = "$dueMs:${phase.name}"

  /** The phase a [key] was for, when it's about the withdrawal due at [dueMs]. */
  fun phaseOf(key: String?, dueMs: Long): NoticePhase? {
    val prefix = "$dueMs:"
    if (key == null || !key.startsWith(prefix)) return null
    return NoticePhase.entries.firstOrNull { it.name == key.removePrefix(prefix) }
  }
}
