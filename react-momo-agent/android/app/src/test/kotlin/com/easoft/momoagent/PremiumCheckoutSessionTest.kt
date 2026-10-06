package com.easoft.momoagent

import org.junit.Assert.*
import org.junit.Test

class PremiumCheckoutSessionTest {
    @Test fun acceptsLegacyAndSignedSessionsButRejectsMalformedTokens() {
        assertTrue(PremiumCheckoutSession.isValid("a".repeat(43)))
        assertTrue(PremiumCheckoutSession.isValid("v1.payload." + "a".repeat(43)))
        for (token in listOf("", "a".repeat(42), "v1.bad.bad", "v1." + "a".repeat(2048))) {
            assertFalse(PremiumCheckoutSession.isValid(token))
        }
    }
    @Test fun legacyReceiptIdentityIsStableAndDistinctForDuplicateProtection() {
        val reference = PremiumCheckoutSession.legacyReference("a".repeat(43))
        assertTrue(Regex("MAM-[a-f0-9]{36}").matches(reference))
        assertEquals(reference, PremiumCheckoutSession.legacyReference("a".repeat(43)))
        assertNotEquals(reference, PremiumCheckoutSession.legacyReference("b".repeat(43)))
    }
    @Test fun verifiedLegacyPurchaseAddsOnlyOneMonthRatherThanRestoringServerBalance() {
        val now = 1_790_899_200_000L
        val receipt = PremiumCheckoutSession.legacyExpiry(now)
        assertEquals(now + PremiumPaymentPolicy.MONTH, receipt)
        assertEquals(now + PremiumPaymentPolicy.MONTH, PremiumPaymentPolicy.renewedExpiry(0, receipt))
        assertEquals(now + 2 * PremiumPaymentPolicy.MONTH, PremiumPaymentPolicy.renewedExpiry(now + PremiumPaymentPolicy.MONTH, receipt))
    }
}
