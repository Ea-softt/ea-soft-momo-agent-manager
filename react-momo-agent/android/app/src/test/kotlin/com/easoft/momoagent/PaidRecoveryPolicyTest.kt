package com.easoft.momoagent

import org.junit.Assert.*
import org.junit.Test

class PaidRecoveryPolicyTest {
    @Test fun newPaidRecoveryCanSetPasswordOnce() {
        assertTrue(PaidRecoveryPolicy.canComplete(false, false, false))
    }
    @Test fun retryRequiresThePasswordAlreadySetByThatRecovery() {
        assertTrue(PaidRecoveryPolicy.canComplete(true, true, true))
        assertFalse(PaidRecoveryPolicy.canComplete(true, true, false))
        assertFalse(PaidRecoveryPolicy.canComplete(false, true, false))
    }
    @Test fun olderUsedRecoveryCannotOverwriteALaterPassword() {
        assertFalse(PaidRecoveryPolicy.canComplete(true, false, true))
        assertFalse(PaidRecoveryPolicy.canComplete(true, false, false))
    }
}
