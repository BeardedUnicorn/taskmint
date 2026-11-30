package com.taskmint.android

/** What TimerSync does once a round has run (headless/cloud.rs). */
enum class AfterRound {
  /** Nothing more: it's done, or it's for the page to see to when TaskMint is next opened. */
  DONE,
  /** The same round again, soon. */
  AGAIN,
  /** The action was done here, but the cloud hasn't heard: a round that only sends, later (running the action again could do it twice). */
  SEND_LATER,
  /** The action can't be done now: say so, and let TaskMint be opened for it. */
  GIVE_UP,
}

/**
 * When a timer button's round (TimerSync) is tried again or given up, and
 * how long the button says what it's doing. Nothing here touches Android,
 * so it's under test (src/test: TimerSyncRulesTest).
 */
object TimerSyncRules {
  /** How long the button says "Pausing…" after a press, at most: past that the round has given up. */
  const val PRESSING_MS = 60_000L

  /** How late after the press its action may still be done: later, a pause would land well after the press. */
  const val ACT_WITHIN_MS = 45_000L

  /** How many times a round that only sends is run, at most: the page sends it when TaskMint is opened. */
  const val SEND_TRIES = 10

  /** The round's reasons (Rust: cloud::Reason) worth another try: the next one may get through. */
  private val PASSING = setOf("offline", "busy", "failed")

  /**
   * What follows a round that ran `action` (or, without one, only sent),
   * `attempt` times before: whether it `acted` (read the cloud, then did
   * it), is `synced`, and why not (`reason`, null when the round couldn't
   * be had at all: no reply, or no token).
   */
  fun after(action: Boolean, acted: Boolean, synced: Boolean, reason: String?, pressedAt: Long, now: Long, attempt: Int): AfterRound {
    if (synced) return AfterRound.DONE
    val passing = reason == null || reason in PASSING
    return when {
      !action -> if (passing && attempt + 1 < SEND_TRIES) AfterRound.AGAIN else AfterRound.DONE
      acted -> if (passing) AfterRound.SEND_LATER else AfterRound.DONE
      passing && inTime(pressedAt, now) -> AfterRound.AGAIN
      else -> AfterRound.GIVE_UP
    }
  }

  /** Whether a press at `pressedAt` may still be acted on at `now`. */
  fun inTime(pressedAt: Long, now: Long): Boolean = now - pressedAt in 0 until ACT_WITHIN_MS

  /** The mark kept while `action`, pressed at `atMs`, is on its way. */
  fun mark(action: String, atMs: Long): String = "$atMs $action"

  /** The action `mark` says is on its way, while it's fresh at `now`; null without one. */
  fun pressing(mark: String?, now: Long): String? {
    val parts = mark?.split(" ", limit = 2)?.takeIf { it.size == 2 } ?: return null
    val atMs = parts[0].toLongOrNull() ?: return null
    return parts[1].takeIf { now - atMs in 0 until PRESSING_MS }
  }
}
