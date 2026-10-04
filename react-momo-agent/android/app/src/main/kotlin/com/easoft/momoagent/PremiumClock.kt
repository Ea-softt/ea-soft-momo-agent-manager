package com.easoft.momoagent

/** Persisted time never moves backward. Same-boot timing includes device deep sleep. */
object PremiumClock {
    fun advance(trusted: Long, previousWall: Long, previousElapsed: Long, previousBoot: Int,
                wall: Long, elapsed: Long, boot: Int): Long {
        val sameBoot = boot == previousBoot && elapsed >= previousElapsed
        val delta = if (sameBoot) elapsed - previousElapsed else maxOf(0L, wall - previousWall, elapsed)
        return trusted + delta
    }
}
