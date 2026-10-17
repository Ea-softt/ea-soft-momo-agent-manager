package com.easoft.momoagent

import org.junit.Assert.assertEquals
import org.junit.Test

class PremiumPaymentPolicyTest {
    private val paidAt = 1_790_899_200_000L
    @Test fun newInstallationReceivesOnlyItsNewMonth() {
        assertEquals(paidAt + PremiumPaymentPolicy.MONTH, PremiumPaymentPolicy.renewedExpiry(0, paidAt + PremiumPaymentPolicy.MONTH))
    }
    @Test fun earlyRenewalKeepsUnusedLocalDays() {
        val oldExpiry = paidAt + 20L * 86_400_000
        assertEquals(oldExpiry + PremiumPaymentPolicy.MONTH, PremiumPaymentPolicy.renewedExpiry(oldExpiry, paidAt + PremiumPaymentPolicy.MONTH))
    }
    @Test fun expiredBalanceStartsFromNewPayment() {
        assertEquals(paidAt + PremiumPaymentPolicy.MONTH, PremiumPaymentPolicy.renewedExpiry(paidAt - 1, paidAt + PremiumPaymentPolicy.MONTH))
    }
    @Test fun referralAddsThreeDaysToUnusedPremium() {
        val expiry = paidAt + PremiumPaymentPolicy.MONTH
        assertEquals(expiry + 3L * 86_400_000, PremiumPaymentPolicy.referralExpiry(expiry, paidAt))
    }
    @Test fun referralStartsThreeDaysWhenPremiumIsExpiredOrUnpaid() {
        assertEquals(paidAt + 3L * 86_400_000, PremiumPaymentPolicy.referralExpiry(0, paidAt))
        assertEquals(paidAt + 3L * 86_400_000, PremiumPaymentPolicy.referralExpiry(paidAt - 1, paidAt))
    }
}
