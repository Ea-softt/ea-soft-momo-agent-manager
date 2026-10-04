package com.easoft.momoagent

import org.junit.Assert.assertEquals
import org.junit.Test

class PremiumClockTest {
    @Test fun sameBootUsesElapsedTimeDespiteWallClockRollback() {
        assertEquals(1100L, PremiumClock.advance(1000, 9000, 500, 1, 0, 600, 1))
    }
    @Test fun sameBootIgnoresWallClockJumpForward() {
        assertEquals(1100L, PremiumClock.advance(1000, 9000, 500, 1, 999999, 600, 1))
    }
    @Test fun rebootIncludesTimeDeviceWasPoweredOff() {
        assertEquals(6000L, PremiumClock.advance(1000, 9000, 500, 1, 14000, 100, 2))
    }
    @Test fun rebootWithClockRollbackCannotReduceTrustedTime() {
        assertEquals(1100L, PremiumClock.advance(1000, 9000, 500, 1, 0, 100, 2))
    }
    @Test fun elapsedTimeResetIsHandledEvenWithoutBootCounter() {
        assertEquals(1100L, PremiumClock.advance(1000, 9000, 500, -1, 9100, 50, -1))
    }
}
